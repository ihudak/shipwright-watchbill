# The API for reporters

For those who write a reporter of their own; Shipwright's is in its plugin `workflows-core`. A reporter tells a server which sessions run, and asks who
else is on an Epic. Both calls are `POST` with a JSON body.

The format is in [`contract/report.ts`](../contract/report.ts), and written as JSON Schema in
[`contract/report.schema.json`](../contract/report.schema.json). Examples are in
[`contract/examples/`](../contract/examples/), and [`tools/simulate.ts`](../tools/simulate.ts) is a
whole client. [what-is-sent.md](what-is-sent.md) says what each field means.

**The schema file does not hold the rules between fields.** A body that the schema accepts can still be
refused: see [Rules between fields](#rules-between-fields).

The other paths under `/api` are for the server's own pages, and may change at any time. One of them is
for you too: see [Versions](#versions).

## Versions

`v` is the version of the format, in a report and in a check. There is one: `1`. Every change of the
format is a new version, one more field too, since a server refuses a field that it does not know.

`GET /api/v1/start` needs no key, and its answer says which versions the server knows:

```json
{ "versions": [1] }
```

It holds more fields, which are for the pages. Ask when your reporter starts, and send the highest
version that both of you know. Ask again when a call is refused with `versions`: the server was updated
or went back to an older version.

## The key

A person makes an API key on the page **Keys**. Send it with each call:

```
Authorization: Bearer wbk_...
Content-Type: application/json
```

A key can report and ask the Epic check, and nothing else. What it reports counts as that person's.
Keep it secret, and send it over https, except to your own machine or home network.

Do not send an `Origin` or a `Sec-Fetch-Site` header: the server takes a call that has another
origin for another website's, and refuses it.

## The two scopes

`reporter.scope` in a report, and `scope` in a check, say what the server is to get:

- `everything`: for the person's own server. All sessions, with machine, place and details.
- `work`: for a team. Only sessions of projects whose `project.yml` names this server.

The reporter chooses what it leaves out. The server cannot tell which projects name it. It can only
refuse fields that a team must not get.

## Rules between fields

Both scopes:

- Each `sessions[].project` is the `id` of an entry in `projects`.
- Each time is a real date, such as `2027-01-31T14:05:00Z`: in UTC, ending in `Z`, with at most three
  digits after the seconds.
- `machine.name`, `machine.container.name`, `projects[].name`, `sessions[].command.name`,
  `sessions[].repo` and `sessions[].details.repo` are not blank. A command or a repository of invisible
  characters alone counts as blank.
- `sessions[].repo` and `sessions[].details.repo` are names alone, never a path or an address: no `/`,
  `\` or `:` in them, no `~` at the start, and neither is `.` or `..`.

Scope `work`:

- No `machine`.
- Each session has a `project`.
- No session has `place`, `details` or `reason`.
- No project has `was`, `address` or `servers`, and no `id` begins with `addr:`.

For the Epic check with scope `work`: `project.id` does not begin with `addr:`.

A project without `project.yml` has the id `addr:` and the SHA-256 of its address. It is for scope
`everything` only, and only its reporter's person sees it. Once it has the file, send the `id` of the
file, and the `addr:` id in `was`: from then on, what this person's other reporters still send under the
`addr:` id stands with the named project, and changes nothing of that project itself.

## POST /api/v1/report

A report is the **whole present state** of one reporter, not a change. Send one on each change, and at
least once a minute: after two minutes without one, the server shows the sessions as *No signal*.

- `reporter.id`: a random UUID in small letters. One for each reporter: two that share one push each
  other's sessions off the wall.
- `reporter.seq`: a whole number that is higher in each report than in the one before.

  Keep both in a file, write the new `seq` before you send it, and go on with both after a restart. Only
  the same `id` can close the sessions that ended while the reporter was away. Those of an `id` that is
  not heard of again stay as *No signal* for three days. Where the file is lost, begin with a new `id`.
- `sessions`: all that run. A session of this reporter that is not in the list is taken off the wall.
- `sessions[].summary`: what the person typed after the place in the session's name, without a leading
  `P<number>`: `S1D1P1 reading lists` gives `reading lists`. Where the name has no place, the whole name
  that they typed. Where they typed nothing, the command and the Epic's title, such as
  `design, Export of reading lists`. Where there is no such title either, an empty text. Everybody in the
  project reads it, also on a server that gets `everything`. So never send a title that Claude made up,
  which can come from other work, and never a reason.
- `sessions[].details.title`: the title that Claude made up, for a session that nobody named. Only the
  session's person sees it, in place of an empty summary.
- `sessions[].repo`: the repository of the Shipwright command that belongs to the project, such as
  `bookstore-api`: its name alone. For a folder in no repository, the last part of the folder's path;
  leave the field out rather than send the name of the home folder or `/`. Everybody who sees the
  session reads it, so what a person does in the session without such a command never changes it: that
  could be the name of a private repository.
- `sessions[].details.repo`: the repository in which the agent makes its changes now, by the same rules.
  Only the session's person sees it, and their cards show it in place of `repo`. Where the last part of
  `details.folder` is its name, or its name and a number such as `bookstore-api-4`, they show the folder
  alone, with that part set off; else both.
- `sessions[].reason`: why the session waits for its person or has stopped, such as
  `Wants permission to run a command`. Only its person sees it. Send it in no other field.

  For a usage limit send `Usage limit` alone, and the limit in `details.limits` with 100 percent, its
  `window` and `resetsAt`. The pages make `Usage limit until 21:00` of it, in the time zone of the person
  who looks, which a reporter in a container does not know. See [Usage limits](#usage-limits).
- `sessions[].details.accountId`: which Claude account the session uses: 16 hex digits in small letters,
  a hash of the ids of the account and its organization. It is the same for all sessions of one account,
  on every machine. Never make it of an e-mail address, which could be guessed.
  `details.organization` is the name of that organization.
- `sessions[].details.plan`: the plan in words, such as `Max`: a text for a person.
- `sessions[].details.limitsAt`: when `details.limits` were read, which can be longer ago than the report.
- `ended`: sessions that are gone. Repeat each one for 10 minutes, so that a lost report loses nothing.
- `reporter.bye`: `true` in the last report of a reporter that ends. Its sessions are then taken off
  the wall, whatever `sessions` holds (crashed ones stay), and it does not turn *No signal*. A goodbye
  without `machine` leaves what the server knows of the machine.

An entry of `ended` says `how`:

- `closed`: the session is removed at once.
- `crashed`: it stays on the wall as *Stopped* for one day, until its person dismisses it.

An end counts only for a session that this reporter still has. One that stands in `sessions` too is
running. Where one report ends a session twice, the later end counts.

Reporters of one person that give the same `machine.name` share one card. What the machine is (`name`,
`os`, `arch`, `cores` and `memoryBytes`) comes from a reporter on the machine itself where there ever was one, also
after its goodbye, and else from the container that was heard last. So always send `machine.container`
from inside a container. The load comes from the reporter on the machine itself while it is heard, and
else from the one that was heard last. What is free is worked out from that reporter's own sizes, so send
`cores`, `memoryBytes` and `diskBytes` of what `machine.load` is measured on.

`machine.load.sessionsMemoryBytes` is the memory of this reporter's **own** sessions, those in its
`sessions`, and not of all on the machine. For *Room for 3 more* the server adds up these values of the
machine's reporters, and divides them by the sessions of the reporters that sent one. Leave the field
out where you do not know it.

`machine.diskBytes` is the whole size of the disk of which `machine.load.disk` says how full it is, in
bytes. The pages work out from the two how much is free, as they do from `machine.memoryBytes` and
`machine.load.memory`. Leave it out where you do not know it: then the percentage stands there alone.

Every percentage is a number from 0 to 100, and not from 0 to 1: `machine.load.cpu`, `memory` and
`disk`, `details.contextPercent` and `details.limits[].percent`.

Text is cut before it is stored: to 200 characters, and addresses and servers to 300. Line breaks and
tabs become spaces, and other control characters are removed, as are the marks that turn the
direction of text (U+202A to U+202E, U+2066 to U+2069).

### The context

- `sessions[].details.tokensIn`: how many tokens stand in the context now, and not how many were ever sent.
- `sessions[].details.contextWindow`: the size of the model's context.
- `sessions[].details.compactAt`: near this many tokens Claude summarizes the conversation by itself, which it
  calls compacting. It is often less than `contextWindow`: 400,000 of 1,000,000. An estimate does.
- `sessions[].details.compactSet`: the size that the person has set for that, where another one is in force. Leave
  it out where theirs is in force, or none is set. The pages take it as a warning: the session forgets earlier
  than its person wants.
- `sessions[].details.autoCompact`: `false` where that is switched off, and else `true`. Leave it out where you
  do not know it, and `compactAt` too.
- `sessions[].details.contextPercent`: how full the context is, as Claude Code says it. That is a percentage of
  `compactAt`. It is one of `contextWindow` where `autoCompact` is `false`, or Claude Code is older than 2.1.336.

The pages show `tokensIn` of `compactAt`, or of `contextWindow` where `autoCompact` is `false`. Where you send
neither, they show the tokens alone. They never work out tokens from the percentage.

They warn of a session whose `compactAt` is less than its person wants: less than the size in their profile,
or, where they gave none there, where it has a `compactSet`, or another of their sessions with the same
`contextWindow` has a larger `compactAt`. A tenth less is no warning, since an estimate does.

### Usage limits

`sessions[].details.limits` has an entry for each limit of the session's account:

- `name` and `note`: texts for a person, out of which the pages read nothing. They show the name where there is
  no `window`, and the note in the panel of the session: what the other fields do not say.
- `window`: what the limit is of: `5h` for five hours, `7d` for seven days, `month` for a month. Without it
  the pages show the name and the percentage, and conclude nothing.
- `model`: the name of the model, such as `Opus`, where the limit is that of one model alone. `opus` is the same.
- `percent`: how much of it is used. Of a budget too.
- `spent` and `budget`: of a budget, what is spent of it and how much it is. An amount needs both: with one of
  them alone the pages show the percentage.
- `currency`: that of the two amounts, in the three capital letters of ISO 4217, such as `EUR`. Without it they
  are US dollars.
- `resetsAt`: when it starts again. Leave it out where you do not know it. Where it has passed and you know
  nothing newer, go on sending the limit as it was: the pages then say since when it is free again.

What the pages conclude:

- All work on an account stops where a limit with the `window` `5h` or `7d` and without a `model` is full.
  For an account that has neither of these, it stops where one with the `window` `month` is full, without a
  `model`. Any other limit can be full, and the work goes on. So where you know the money that a plan has
  beside its five hours and seven days, but not these, send it without `window`, or the account looks used up.
- A seat with a budget is known by that: it has a `month`, and neither `5h` nor `7d`. The `plan` says nothing
  to the pages.
- Sessions that tell the same end of their seven days (`7d` without a `model`, up to a minute apart) belong
  to one account, also where only some of them have an `accountId`.
- Sessions without an `accountId` that tell no end of seven days stand together where their five hours end at
  the same time. Those that tell a `month` and nothing else stand together where `budget` and `currency` are the
  same. An end that has passed puts nothing together.
- An account is called by its `organization`, and else by its `account`. An organization called
  `…'s Organization`, as Claude names that of one person, is not shown.
- An `account` without `accountId`, `plan` and `limits` is another way of paying, such as an API key or a cloud
  provider, and its name is what it is called by.

### The answer

```json
{ "ok": true, "projects": [{ "id": "7d2f8c1a-6d4e-4f0a-9b7c-2e5a1d8c4b01", "status": "member" }] }
```

`status` is the person's status in each project of the report. An `addr:` id whose project has got its name
is answered with the status in the named one, so with `pending` or `removed` too:

| `status` | Meaning |
|---|---|
| `member` | They are in it. Others in it see their sessions |
| `pending` | They wait: an admin has to let them in, or their key is not the project's. Only they see their sessions |
| `removed` | An admin removed them. Only they see their sessions |

A report that is not newer than the last one of its reporter changes nothing, and does not count as a
sign of life. The answer is then:

```json
{ "ok": true, "stale": true, "projects": [] }
```

For a late copy of an older report that is as it should be: do nothing. Where your **newest** report gets
this answer, the server knows a higher `seq` of this `id`: your file is an old one, or another reporter
uses the `id` too. Take a new `id`, store it, and send the whole state again.

## POST /api/v1/epic-check

Ask when a command starts on an Epic. Do not wait long: a command must not hang on it. Wait two seconds,
and then go on.

```json
{
  "v": 1,
  "scope": "work",
  "project": { "id": "3f2b8c1a-6d4e-4f0a-9b7c-2e5a1d8c4b10", "name": "Orchard", "key": "wbp_example" },
  "key": "ORCH-010-02",
  "sessionId": "0f3a77c1-1d2e-4a5b-8c6d-000000000001"
}
```

The check counts like a report for the person's place in the project: it can bring them in.

### The answer

```json
{
  "status": "member",
  "others": [
    {
      "person": "Marko", "you": false, "command": "implement", "kind": "running",
      "since": "2027-01-31T13:40:00.000Z", "lastSeen": "2027-01-31T14:05:00.000Z"
    }
  ]
}
```

`others` holds at most 20 sessions that the person may see, that work on the same Epic key (upper and
lower case count the same) and whose command has `works: true`. The asking session is not among them,
and neither is one that crashed or was dismissed.

| `kind` | The session | `since` is when |
|---|---|---|
| `running` | Runs a command on the Epic | the command started |
| `open` | Is still open, and its command has ended | the command ended |
| `silent` | Nothing is heard from its reporter | the command started |

`you` is true for the person's own sessions, and only then is `machine` given.

## Refused calls

Each refusal is a JSON body with one sentence for a person, and `field` where a field is at fault:

```json
{
  "error": "sessions[3].details.contextPercent has to be a number from 0 to 100",
  "field": "sessions[3].details.contextPercent"
}
```

`field` is the path of the first wrong field, in the order of the schema. The sentence names the rule
that it breaks, also where that is a [rule between fields](#rules-between-fields). It never repeats the
value that you sent. Where the body has a field that the format does not have, and its name does not look
like that of a field, `field` is the object that holds it.

A version that the server does not know is refused with those that it knows:

```json
{ "error": "This server does not know version 2 of the report", "field": "v", "versions": [1] }
```

| Status | When |
|---|---|
| 400 | The body is not JSON: *The request is not valid* |
| 400 | The version is not known, or the body does not fit the schema, or breaks a rule between fields: with `field` |
| 400 | The person would have more than 1000 sessions, or be in more than 300 projects |
| 401 | *The API key is missing or not valid*: also one that was revoked |
| 403 | The call has the headers of another website |
| 413 | *The request is too large* |
| 415 | The `Content-Type` is not one that the server reads |
| 429 | Too many calls. The header `Retry-After` says how many seconds to wait |
| 500 | *Something went wrong*: the server's log says what |

A report is taken as a whole or not at all.

## Limits

| What | At most |
|---|---|
| Reports with one key | 600 a minute |
| Epic checks with one key | 120 a minute |
| Calls without a valid key from one address | 10 a minute, for each of the two paths |
| Body of a report | 1 MiB |
| Body of a check | 16 KiB |
| `projects` in a report | 100 |
| `sessions` in a report | 200 |
| `ended` in a report | 500 |
| `sessions[].details.addedFolders`, `sessions[].details.limits` | 20 each |
| `projects[].servers` | 3 |
| Ids and keys | 1 to 300 visible ASCII characters, no spaces, and not `.` or `..` |
| Names | 1 to 300 characters |
| Free text | 10,000 characters |
| `place.screen`, `place.desktop` | 0 to 99 |
| Percentages | 0 to 100 |
| Sessions of one person on the server | 1000 |
| Projects of one person | 300 |

Send no field that the format does not have: the whole report is refused.
