# threadblame

**Your JVM is stuck. This tells you which thread to blame.**

```bash
jstack -l <pid> | npx github:tathagata1010/threadblame
```

A thread dump has the answer in it, spread over hundreds of lines of stack traces. threadblame reads the dump and prints the conclusion:

```text
3 problems need attention

  Deadlock between 2 threads
    "order-worker" waits for a lock held by "stock-worker". "stock-worker" waits for a
    lock held by "order-worker". None of them can continue without a restart.
    → Take the locks in the same order everywhere, or use tryLock with a timeout.

  "ledger-export" is holding up 5 other threads
    It holds the lock while at Stuck.nap(Stuck.java:6).
    → Move slow work such as I/O out of the locked section.
```

Nothing is uploaded. Production thread dumps contain class names, hostnames and customer details, so they shouldn't be pasted into someone else's website.

## Find what never moves

Take two dumps about ten seconds apart and pass both:

```bash
jstack -l <pid> >> dump.txt; sleep 10; jstack -l <pid> >> dump.txt
npx github:tathagata1010/threadblame dump.txt
```

With two or more, it also finds threads that haven't moved and threads that are burning CPU.

## What it finds

| Finding | How |
|---|---|
| Deadlocks | Follows lock owners, including `ReentrantLock` when you use `jstack -l` |
| One thread holding up others | Traces each blocked thread back to the thread at the front |
| Exhausted pools | Every thread in a pool is waiting, and none of them is idle |
| Busy loops | CPU time between two dumps, as a share of one core |
| Frozen threads | Same stack and almost no CPU across every dump |

It works with `jstack`, `jcmd <pid> Thread.print` and `kill -3` output from HotSpot JVMs. Use `--json` for scripts. The exit code is 1 when it finds a serious problem, so you can use it in a health check.

## What it can't see

- `jstack` leaves out most virtual threads.
- A read lock doesn't record who holds it, so those waits can't be traced.
- CPU figures need Java 11 or later and at least two dumps.

## Development

`npm test` runs against real dumps from [test/Stuck.java](test/Stuck.java), a small program written to get stuck in four different ways. Needs Node 18 or later and has no dependencies.

MIT © Tathagata Nandi
