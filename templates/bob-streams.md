# Streams — {project-name}

The streams of work the front door reports on, in the order it always reports them (Bob Rule 35, "One board, the same
streams in the same order"). The front door writes this file the first time more than one stream runs at once, shows
the list to the owner before the first board, and keeps it current. A change to the list is the first line of the next
board.

This file holds the list only. Where each stream stands comes from the Blueprint, never from here.

- **Seven streams at most.** More than that and the board stops being readable: merge the smallest.
- **Stream 1 is always the overall goal and finish line**, in the goal's own words.
- **Name:** the outcome, in the owner's words. No step numbers, ticket numbers or tool names.
- **Covers:** one line on what is in the stream and, where it could be read too widely, what is not.
- **Ends when:** the finish line, as something the owner could see for themselves.
- **Work in it:** the roadmap rows (or, without a roadmap, the open items) that belong to it. Every open piece of work
  is in exactly one stream. A check or a measurement sits with the stream it measures.
- **The last stream is how the project is run** (rules, tools, safety checks, clean-up), when there is any such work.

| # | Name | Covers | Ends when | Work in it |
|---|---|---|---|---|
| 1 | Overall goal and finish line | {the goal sentence} | {the finish line} | {rows} |

## The board

Every board has the same shape. Every stream is listed, in the order above, even when nothing moved.

```
Waiting on you: {each item, naming its stream; or "nothing waiting on you"}
Changes to the streams: {only when the list above changed}

1 · {name}
   Stands:     {against its finish line}
   Changed:    {since the last board, or "no change"}
   Next:       {the next step}
   Waiting on: {what or whom, or "nothing"}
2 · {name}
   …
Fits no stream: {open work not in the list above, or leave the line out}
```

**When:** when the owner asks where things are, at session start, when a stream reaches its finish line, and at these
times of day while work runs across days: {two times, in the owner's time zone, until they pick others}.

**Between boards:** one line at most, starting with the stream's name. Break in only for a decision that is the
owner's, or for something broken that the owner would see.
