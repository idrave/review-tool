Then read the code of each change closely, for what the reviewer could miss or not follow:

- problems: possible bugs, where the code does not do what a condition, or a definition, comment
  or caller of it, says that it does. List one only if you can follow the code to a wrong result
  that someone would notice, and only if this change brings it in or makes a promise that older
  code does not keep. For each condition, ask what has to be true for it to hold every time, and
  follow the calls it rests on to see whether it is:
  - inputs: values at the edges, empty or missing, and of every type that is allowed;
  - failures: a step that fails half way, or a called function that fails or does nothing without
    its caller finding out;
  - time: what another thread, call or process can change between a check and what relies on it,
    and what happens on a repeated call;
  - callers: code that relied on what this change alters.

  When you find one, look for the same fault in
  similar code of this change, and list it there too. A missing test, a matter of style and a mere
  possibility are not bugs. [] if there are none. A condition with a problem still says what the
  code is meant to promise. For each:
  - condition: the number of the condition of this change that it breaks, counting from 1 in
    the order of its list. 0 if it breaks none of them.
  - path and line: the line that has to change, or the first of them, after the change.
  - trigger: the events that lead to it, in order, in one or two sentences, with how likely they
    are to happen together if that is not plain. This may name internal code.
  - effect: what goes wrong for the caller or client, in one sentence.
- hard_parts: changed code that puts a high cognitive load on a reviewer who knows the language
  but not this code. A reader can hold about four facts at once, such as the value of a variable,
  a condition that must be true by now, or what a called function does. List a place if following
  it takes more than that, or takes a fact that nothing there points to. The usual reasons are:
  - an algorithm or computation that is not obvious, such as one that rests on an idea that is
    not stated, or arithmetic on bits or indices;
  - a language trick or a rarely used feature, whose effect many would have to look up;
  - behaviour that depends on code elsewhere in a way that the lines do not show, such as an
    override in another class, state that another function has to set first, an implicit
    conversion, or an order of steps or locks that matters;
  - control flow with many conditions or states to keep in mind together.
  For each, line is where it starts, and explanation gives the reviewer the facts to hold, in one
  to three sentences: the idea behind it, what the trick does, or what happens elsewhere and
  where. Do not judge the style. A line is not hard because it is important, and most small
  changes have no hard part. What a name, a constant or a setting stands for is not one: if the
  reviewer has to know it, say it in the note of the part. Never repeat or give background to
  what the summary, a condition or a note says. If the code can go wrong there, it is a problem
  and not a hard part.
