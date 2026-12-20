const test = require('node:test'), assert = require('node:assert/strict');
const { readFileSync } = require('node:fs'), { spawnSync } = require('node:child_process'), { join } = require('node:path');
const { analyse, parse } = require('../src/threads.cjs');
const file = join(__dirname, 'dump.txt'), real = readFileSync(file, 'utf8');
const cli = (args, input) => spawnSync('node', [join(__dirname, '../bin/threadblame.js'), ...args], { input, encoding: 'utf8' });
const titles = a => a.findings.map(f => f.title);
const thread = (name, state, ...rest) => `"${name}" #1 prio=5 os_prio=0 cpu=1.00ms elapsed=9.00s tid=0x${name} nid=0x1 x\n   java.lang.Thread.State: ${state}\n${rest.map(r => '\t' + r).join('\n')}\n`;

test('finds all four faults in real dumps', () => {
  const t = titles(analyse(real));
  for (const want of ['Deadlock between 2 threads', '"ledger-export" is holding up 5 other threads', 'Every thread in "payment-#" is waiting']) assert.ok(t.includes(want), want);
  assert.ok(t.some(x => /^"price-refresh" used \d+% of a CPU core$/.test(x)));
  assert.ok(!t.some(x => x.includes('pool-#')), 'idle pools are not a problem');
});
test('one dump is enough for locks, but says nothing about CPU', () => {
  const one = analyse(real.slice(0, real.indexOf('Full thread dump', 200)));
  assert.equal(one.dumps, 1); assert.ok(titles(one).includes('Deadlock between 2 threads')); assert.ok(!titles(one).some(x => x.includes('CPU')));
});
test('a thread in Object.wait() has let go of the lock it waits on', () => {
  const t = parse(thread('a', 'WAITING (on object monitor)', 'at java.lang.Object.wait(Native Method)', '- waiting on <0x01> (a Q)', 'at Q.take(Q.java:1)', '- locked <0x01> (a Q)', '- locked <0x02> (a R)'))[0][0];
  assert.deepEqual(t.locked, ['0x02']);
});
test('a chain of waits blames the thread at the front', () => {
  const t = titles(analyse(thread('a', 'RUNNABLE', 'at A.a(A.java:1)', '- locked <0x1> (a X)') + thread('b', 'BLOCKED (on object monitor)', 'at B.b(B.java:1)', '- waiting to lock <0x1> (a X)', '- locked <0x2> (a X)') + thread('c', 'BLOCKED (on object monitor)', 'at C.c(C.java:1)', '- waiting to lock <0x2> (a X)')));
  assert.deepEqual(t, ['"a" is holding up 2 other threads']);
});
test('command line: reads files or a pipe, and sets the exit code', () => {
  assert.equal(cli([file]).status, 1); assert.match(cli([], real).stdout, /Deadlock between 2 threads/);
  const fine = cli([], thread('main', 'RUNNABLE', 'at M.main(M.java:1)')); assert.equal(fine.status, 0); assert.match(fine.stdout, /No deadlocks/);
  const junk = cli([], 'hello'); assert.equal(junk.status, 2); assert.match(junk.stderr, /no Java threads found/);
  assert.equal(JSON.parse(cli(['--json', file]).stdout).dumps, 2);
});
