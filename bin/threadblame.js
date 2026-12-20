#!/usr/bin/env node
const { readFileSync } = require('node:fs');
const { parseArgs } = require('node:util');
const { analyse } = require('../src/threads.cjs');

const HELP = `threadblame - read a Java thread dump and find out which thread to blame

Usage
  jstack -l <pid> | threadblame
  threadblame dump.txt [more.txt]

Pass two or more dumps, taken a few seconds apart, to also find frozen and busy threads.

Options
      --json    print the result as JSON
  -h, --help    show this help

Exit codes: 0 nothing serious, 1 a serious problem, 2 the dump couldn't be read
`;
const on = (process.stdout.isTTY && !process.env.NO_COLOR) || process.env.FORCE_COLOR;
const paint = c => s => (on ? `\x1b[${c}m${s}\x1b[0m` : s);
const bold = paint(1), dim = paint(2), red = paint(31), yellow = paint(33), green = paint(32);
const wrap = (s, pad, width = 88) => s.split(' ').reduce((l, w) => { if ((l.at(-1) + w).length + pad.length > width) l.push(''); l[l.length - 1] += w + ' '; return l; }, ['']).map(x => pad + x.trimEnd()).join('\n');

function main() {
  const o = parseArgs({ allowPositionals: true, options: { json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } });
  if (o.values.help || (!o.positionals.length && process.stdin.isTTY)) return console.log(HELP);
  const text = o.positionals.length ? o.positionals.map(f => readFileSync(f, 'utf8')).join('\n') : readFileSync(0, 'utf8');
  const a = analyse(text);
  if (!a) throw new Error('no Java threads found. Pass the full output of jstack -l or jcmd <pid> Thread.print.');
  const bad = a.findings.filter(f => f.level === 'bad').length;
  if (bad) process.exitCode = 1;
  if (o.values.json) {
    return console.log(JSON.stringify({ dumps: a.dumps, threads: a.threads.length, states: a.states, findings: a.findings.map(f => ({ ...f, threads: f.threads.map(t => t.name) })) }, null, 2));
  }
  const title = bad ? red(`${bad} problem${bad > 1 ? 's need' : ' needs'} attention`) : a.findings.length ? yellow('No major problem, but look at this') : green('No deadlocks or blocked threads');
  console.log('\n' + bold(title) + '\n');
  for (const f of a.findings) console.log('  ' + (f.level === 'bad' ? red : yellow)(bold(f.title)) + '\n' + wrap(f.body, '    ') + '\n' + wrap('→ ' + f.fix, '    ') + '\n');
  console.log(dim(`${a.threads.length} threads in ${a.dumps > 1 ? `the last of ${a.dumps} dumps` : '1 dump'}: ${Object.entries(a.states).sort((x, y) => y[1] - x[1]).map(([k, n]) => `${n} ${k.toLowerCase().replace('_', ' ')}`).join(', ')}`));
  if (!a.findings.length && a.dumps === 1) console.log(dim('Still feels stuck? Take a second dump a few seconds later and pass both.'));
  console.log();
}
try { main(); } catch (e) { console.error('threadblame: ' + e.message); process.exitCode = 2; }
