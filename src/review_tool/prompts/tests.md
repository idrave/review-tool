Say how well tests check each condition, and each internal change:

- cases: what a test would have to check for this condition to be safe, one by one. The tool
  counts these to say how well the condition is tested, so list all of them, also the ones
  without a test, and nothing else:
  1. each thing that the caller sees in this situation: one case each, so a result
     code and its text are two. For a precondition that is each thing in on_violation.
  2. each call or method that the condition is for, if there are several with code of their
     own: one case each, instead of those of 1 if they all give the same result.
  3. each different way into the situation that has a branch of its own, in the changed code
     or in code that did not change but has to keep a new promise too.
  For an invariant, the cases are instead the changed methods that could break it.
  Do not add combinations of these, unusual inputs that take the same path, anything that did
  not change, or a case that has to hold if another one does.
  For each case:
  - text: what is checked, in at most fifteen words, with the call or input if the cases
    differ in that.
  - weak: a wrong result for this very case that the tests given would let pass. "" if there is
    none, or no tests. Do not name what other cases check. That a test checks an error code and
    not its text is weak only if its input could also give that code for another reason.
  - tests: the tests that check this case. [] if none does. One test can check several cases.
  For each test, lines are the lines that would fail if this case did not hold: the
  assertions, not the setup. Take them from the body of that test. If a helper does the asserting,
  give the line that calls it. Copy the test's name exactly as it is written in the file. If a
  whole script is one test, its name is the file's name.
  level says how the test reaches the code:
  - unit: it calls functions or methods directly. That includes calling the handler of an
    RPC or service with a request object, as no client and no transport is involved.
  - component: it uses the interface of one process or node as a client does, through a real
    client, publisher or subscriber, even if both ends run in the test's own process. What
    that process depends on may be faked.
  - integration: it runs two or more of the system's real processes or nodes together.
  through is the line that shows this, such as the one that makes the call on the client or
  starts the processes, and the file it is in, which may be a helper. "" in both for unit.
  For a condition at the process level, look for all three. Component and integration tests
  are often in a folder, package or language of their own, and name the call, topic or service
  and not the code behind it.
- untested: for an internal change, the behaviour it has to preserve that no test would catch
  it breaking, in one sentence. "" if the tests would catch it, or for a change in behaviour.

Judge a test by what it does, not by its name. A test that only runs the code does not check a
case.
