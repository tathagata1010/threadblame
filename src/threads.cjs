// Reads the text printed by jstack or jcmd Thread.print and explains what is stuck.
(function (root) {
  const IDLE = /ThreadPoolExecutor\.getTask|ForkJoinPool\.(awaitWork|runWorker)|ReferenceQueue\.remove|Reference\.waitForReferencePendingList|TimerThread\.mainLoop|EPoll\.wait|WEPoll\.wait|KQueue\.poll|Net\.accept|ServerSocket\.(implA|a)ccept|SelectorImpl\.select|SynchronousQueue|DelayedWorkQueue\.take|TaskQueue\.(take|poll)|InnocuousThread/;
  const APP = f => !/^(java|javax|jdk|sun|com\.sun)\./.test(f);

  function parseOne(chunk) {
    const threads = [];
    let t = null, owns = false;
    for (const line of chunk.split(/\r?\n/)) {
      if (/^Found (one|\d+) Java-level deadlock/.test(line)) break;
      let m = /^"(.*)"\s+(.*)$/.exec(line);
      if (m && /\b(tid|nid|prio|os_prio|cpu)=/.test(m[2])) {
        const num = k => { const x = new RegExp('\\b' + k + '=([\\d.]+)(ms|s)').exec(m[2]); return x ? x[1] * (x[2] === 's' ? 1000 : 1) : null; };
        t = { name: m[1], tid: (/\btid=(\w+)/.exec(m[2]) || [])[1], daemon: /\bdaemon\b/.test(m[2]), cpu: num('cpu'), elapsed: num('elapsed'), state: null, frames: [], locked: [], waits: null };
        threads.push(t); owns = false;
        continue;
      }
      if (!t) continue;
      if ((m = /java\.lang\.Thread\.State: (\w+)/.exec(line))) t.state = m[1];
      else if ((m = /^\s+at (?:[\w.@-]+\/)*(.+)$/.exec(line))) t.frames.push(m[1].trim());
      else if ((m = /- (waiting to lock|waiting to re-lock in wait\(\)|waiting on|parking to wait for)\s+<(\w+)>(?: \(a (.+?)\))?/.exec(line))) {
        if (!t.waits) t.waits = { how: m[1], id: m[2], type: m[3] || 'object' };
      } else if ((m = /- locked <(\w+)>/.exec(line))) t.locked.push(m[1]);
      else if (/Locked ownable synchronizers/.test(line)) owns = true;
      else if (owns && (m = /^\s+- <(\w+)>/.exec(line))) t.locked.push(m[1]);
      else if (line.trim() === '') owns = false;
    }
    for (const x of threads) {       // Object.wait() releases the monitor it waits on
      if (x.waits && /waiting on|re-lock/.test(x.waits.how)) x.locked = x.locked.filter(l => l !== x.waits.id);
      x.java = x.state !== null;
      x.idle = x.state !== 'BLOCKED' && x.frames.some(f => IDLE.test(f));
      x.at = x.frames.find(APP) || x.frames[0] || '';
    }
    return threads;
  }

  function parse(text) {
    const marks = [...text.matchAll(/^.*Full thread dump.*$/gm)].map(m => m.index);
    const chunks = marks.length ? marks.map((s, i) => text.slice(s, marks[i + 1])) : [text];
    return chunks.map(parseOne).filter(d => d.length);
  }

  function links(threads) {
    const owner = new Map();
    threads.forEach(t => t.locked.forEach(l => owner.set(l, t)));
    const next = new Map();
    for (const t of threads) {
      if (!t.waits || t.waits.how === 'waiting on') continue;
      const o = owner.get(t.waits.id);
      if (o && o !== t) next.set(t, o);
    }
    return next;
  }

  function deadlocks(next) {
    const seen = new Set(), out = [];
    for (const s of next.keys()) {
      const path = [];
      let t = s;
      while (t && !seen.has(t)) { seen.add(t); path.push(t); t = next.get(t); }
      const i = t ? path.indexOf(t) : -1;
      if (i >= 0) out.push(path.slice(i));
    }
    return out;
  }
  const pool = n => n.replace(/\d+/g, '#');
  const key = t => t.tid || t.name;

  function analyse(text) {
    const dumps = parse(text);
    if (!dumps.length) return null;
    const threads = dumps[dumps.length - 1], next = links(threads), findings = [];
    const add = (level, title, body, who, fix) => findings.push({ level, title, body, threads: who, fix });

    const cycles = deadlocks(next), dead = new Set(cycles.flat());
    for (const c of cycles) add('bad', `Deadlock between ${c.length} threads`,
      c.map(t => `"${t.name}" waits for a lock held by "${next.get(t).name}".`).join(' ') + ' None of them can continue without a restart.',
      c, 'Take the locks in the same order everywhere, or use tryLock with a timeout.');

    const held = new Map();
    for (const t of next.keys()) {
      if (dead.has(t)) continue;
      let o = next.get(t); const path = new Set([t]);
      while (next.has(o) && !dead.has(o) && !path.has(o)) { path.add(o); o = next.get(o); }
      held.set(o, (held.get(o) || []).concat(t));
    }
    for (const [o, w] of [...held].sort((a, b) => b[1].length - a[1].length))
      add(w.length > 2 || dead.has(o) ? 'bad' : 'warn', `"${o.name}" is holding up ${w.length} other thread${w.length > 1 ? 's' : ''}`,
        dead.has(o) ? 'It is part of the deadlock, so these threads are stuck too.' : `It holds the lock while at ${o.at || 'native code'}.`,
        [o, ...w], dead.has(o) ? 'Fixing the deadlock frees these as well.' : 'Move slow work such as I/O out of the locked section.');

    const groups = new Map();
    for (const t of threads) if (t.java) { const k = pool(t.name); groups.set(k, (groups.get(k) || []).concat(t)); }
    for (const [k, g] of groups) {
      if (g.length < 4 || g.some(t => t.idle || t.state === 'RUNNABLE')) continue;
      const at = new Map(); g.forEach(t => at.set(t.at, (at.get(t.at) || 0) + 1));
      const [where, n] = [...at].sort((a, b) => b[1] - a[1])[0];
      add('bad', `Every thread in "${k}" is waiting`, `All ${g.length} threads are busy waiting, ${n} of them at ${where}. New work for this pool will queue.`, g, 'Check what they wait for, and put a timeout on that call.');
    }

    if (dumps.length > 1) {
      const first = new Map(dumps[0].map(t => [key(t), t]));
      const rest = dumps.slice(1).map(d => new Map(d.map(t => [key(t), t])));
      const burn = [], stuck = [];
      for (const t of threads) {
        const a = first.get(key(t));
        if (!a || !t.java) continue;
        if (a.cpu != null && t.cpu != null && a.elapsed != null && t.elapsed > a.elapsed) {
          const share = (t.cpu - a.cpu) / (t.elapsed - a.elapsed);
          if (share > 0.5) burn.push([t, share]);
        }
        const sig = x => x.frames.join('|');
        if (!t.idle && t.frames.some(APP) && !dead.has(t) && !next.has(t) && (t.cpu == null || a.cpu == null || t.cpu - a.cpu < 50) && rest.every(d => { const x = d.get(key(t)); return x && sig(x) === sig(a); })) stuck.push(t);
      }
      burn.sort((a, b) => b[1] - a[1]);
      for (const [t, s] of burn) add('warn', `"${t.name}" used ${Math.round(s * 100)}% of a CPU core`, `Measured between the first and last dump. It is now at ${t.at}.`, [t], 'Look for a loop without a pause or an exit condition.');
      if (stuck.length) add('warn', `${stuck.length} thread${stuck.length > 1 ? 's have' : ' has'} not moved between dumps`, 'The stack is identical in every dump and it used almost no CPU.', stuck, 'If these should be doing work, look at the call at the top of the stack.');
    }
    const states = {};
    threads.forEach(t => { if (t.java) states[t.state] = (states[t.state] || 0) + 1; });
    return { dumps: dumps.length, threads, states, findings, blocker: t => next.get(t) };
  }
  const api = { analyse, parse };
  if (typeof module !== 'undefined') module.exports = api; else root.Threads = api;
})(this);
