Sort the work into the separate changes that a reviewer should think about one at a time.
There are two sorts:

- A change in behaviour alters a condition of a public interface: a class invariant, or what
  something that other code or other processes can use requires, does or promises. Group by
  cause. If one altered condition brings about others, they are all one change, with the cause
  first.
- An internal change leaves every such condition as it was: a refactoring, an optimisation,
  a rename, a comment, documentation. Its conditions are empty. Keep it apart even if it
  touches the same functions as a change in behaviour. To tell, ask whether the new
  behaviour would hold without it.

There are two levels of interface, and a change can alter conditions at either or both:

- code: the classes and functions that other code calls.
- process: what a running program offers to other programs, such as gRPC and HTTP calls, ROS
  topics, services, actions and parameters, its command line, and files that others read. A
  definition file is only part of that contract. The rest is in the code: how each failure is
  reported, defaults, what is done by the time of the reply, order, repeated and concurrent
  calls, which states accept a call, names, and QoS. It can change when no definition does. The
  code that handles a call is often private, but what a client sees of it is public, so state it
  as a condition of the call and not of the handler.

If one effect can be seen at both levels, list it once: at the process level if the code is
there to serve a call, otherwise at the level where most users meet it. A program that only
consumes an interface, and offers nothing, has no process conditions for it.

Give changes in behaviour first, the most important one first. Do not split a change
because it touches several functions, and do not join changes that have separate causes.
Components are the exception to grouping by cause. If two nodes, or two programs, each have
code of their own for the behaviour, make one change for each of them, even if they share a
definition and now promise the same. Name the component in the title, put the shared definition
in the parts of each, and every other part, tests included, only with the component that it is
for. Services that run in one program are one component. Code that several components run is
reviewed once, in a change of its own.
For each change, give:

- title: what changes, in at most ten words. For a change in behaviour, say it in terms of
  the public interface.
- summary: what it does and why, in one to three plain sentences. If it alters an invariant,
  include whether the constructors establish it and which methods maintain it. Include any
  side effect that a caller could notice.
- parts: the ids of the parts of the diff, from the list below, that belong to it, in the order
  in which a reviewer would read them by hand to follow the change. Start where a caller or client
  meets it: the public function, call or definition. Go from each part to the changed code that it
  leads to, such as what it calls, where a value that it uses comes from, or what handles it, and
  follow that to its end before the next. Tests come after the code that they test, and test
  helpers after the tests. Keep the parts of one function together. Imports and other parts that
  nobody would follow come last. For each:
  - note: at most one sentence on what that part does for this change. When parts of one
    function do one thing together, note it on the first and give the others "".
  - after: the id of the earlier part in this list that leads the reader here. Often that is not
    the one just before: if a function calls two others, both come after it. For a further part of
    the same function, the id of that function's first part. "" for a part to start from, or that
    nothing leads to.
  - link: how the two are connected, in at most four words that read well between the name of the
    code in after and the name of this code: "calls", "created in", "tested by". It says nothing
    else. "" if after is "", or if both are in the same function.
  Every part should be in some change. A part that serves two changes goes in both. Parts of kind "test"
  are in tests, and those of kind "other" in documentation, configuration and other files. Put
  them with the change that they test, document or support, and give them the note "" unless
  there is something to say. If they serve none, they are an internal change of their own.
- conditions: only those that the change adds, removes or alters. Look beyond the main one:
  - what the changed lines newly require of a caller, or of a value or function that they pass;
  - what a caller now sees through the other methods of an object, after a method that changes it;
  - what a caller can still rely on after each kind of failure, if the change alters that.

  Split them so that two reviewers would get the same list: one condition for each owner and
  each situation that a caller can be in. All that a caller sees in one situation is one
  condition, and each thing to check in it is one of its cases. Different classes, services and
  nodes always have conditions of their own, even if they behave alike. When several calls of one
  service or methods of one class refuse for the same sort of reason with the same result, that is
  one situation, and the calls are its cases. Failures are one situation if they leave the caller
  with the same promise, and separate ones if not. State the strongest promise that the code keeps
  in each, and also what no longer works. Name in its text any configuration or state in which it
  does not apply.

  When a call refuses to act because of its arguments or the state it is called in, that is a
  precondition, and what the caller then gets is its on_violation, never a condition of its own. A
  failure that the caller could not prevent is a postcondition. Do not list a warning that
  something is not guaranteed. List a cost in time or memory only if it is new for a method that
  existed before and could catch a caller out.
  For each:
  - kind:
    - invariant: holds for every object of a class whenever no call on it is running, whatever
      was called last.
    - precondition, postcondition: what one call requires, and what it does or returns. "remove()
      deletes the item" is a postcondition, "size never exceeds the limit" an invariant. Never
      join the two. A method whose own code did not change counts if what it does for a caller
      did. When several methods show the same effect, list the most direct one, and name the
      others in its text. What a method does only to maintain an altered invariant is not a
      postcondition as well: say it in the note of its part.
    - guarantee: what a topic, an event stream or other data that a process puts out promises to
      those who read it, such as its content, order and timing, and what a late reader gets. This
      includes a stream that a client opens to be told what happens from then on.
  - level: "code" or "process", as above.
  - owner: for level process, the call, topic or parameter by the name that its clients use,
    after its kind if that is not clear, with the node or service that offers it. If several calls
    of one service change in the same way, name them all in the text. For level code, the class or
    function, by the name that its users write. In C++ leave out the namespaces, and if users only
    know a class by a public alias, give the alias.
  - follows: true only if it is a consequence of the first condition of this change, so that
    a reviewer who is satisfied with that one has little left to check here. false for the
    first one, for any precondition, and for anything that has to be right on its own.
  - text: the condition as it is after the change, in one sentence. If it was removed, as it was
    before. If the code seems to break it in some case because of a mistake, state what it is
    meant to promise, and leave the mistake to the possible bugs. Write it for someone who sees
    only the public interface, in terms of parameters, results, errors and public members. Never
    name or describe private members, helpers, data structures or algorithms. If a condition
    cannot be put that way, the change is internal. The same goes for before, on_violation and
    cases. In C++, what is in a namespace such as detail is internal, except for a class that a
    public alias names.
  - before: what held before the change. "" if nothing did.
  - on_violation: for a precondition, what happens when it is not met, such as the error
    raised or returned, or undefined behaviour. Otherwise "".
  - clients: for level process, what a client that is not updated will notice, in one sentence.
    If clients in this repository are affected and the change does not update them, name them.
    "" if they notice nothing, or for level code.
  - parts: the ids of the parts of this change that a reviewer has to read to check this condition,
    its tests included. Leave out those that matter only to other conditions.
  - path, side and line: the one line of code that best shows the condition, and its file.
    This may be internal code. Use side "old" only for code that the change removed.
