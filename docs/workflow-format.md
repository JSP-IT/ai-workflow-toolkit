# The format of a workflow

**Export** in the menu of a workflow gives one JSON file, and **Import** makes a workflow of it on any installation. The
folder [examples/](../examples) has one of each template in English and in Finnish, with invented files to run them with.

```json
{
  "format": "ai-workflow",
  "version": 1,
  "name": "Short summary",
  "description": "",
  "tags": ["text"],
  "definition": {
    "nodes": [
      { "id": "start", "type": "start", "name": "Start", "position": { "x": 0, "y": 120 },
        "config": { "inputs": [{ "name": "text", "label": "Text", "type": "longtext", "required": true }] } },
      { "id": "summary", "type": "ai.summarize", "name": "Summarise", "position": { "x": 260, "y": 120 },
        "config": { "connectionId": "default", "text": "{{ input.text }}", "sentences": 2 },
        "settings": { "maxAttempts": 3, "backoffSeconds": 5, "timeoutSeconds": 120, "onError": "fail" } }
    ],
    "edges": [{ "id": "start:out-summary", "source": "start", "output": "out", "target": "summary" }],
    "variables": []
  },
  "requires": []
}
```

- **`nodes`**: `id` is the name of the step in expressions: letters, digits and underscores. `type` and `config` are
  described in [components.md](components.md).
- **`edges`**: `output` is the way out of the source step: `out` for most, `approved` and `rejected` for an approval,
  `true` and `false` for a condition, and `error` for the error branch.
- **`variables`**: names with a starting value. The step *Set variables* changes them.
  A variable can also have a `label`.
- **`requires`**: the names of the connections, agents, workflows, collections and tools that the workflow uses. When the
  other installation has one with the same name, the import uses it. Otherwise it tells what you have to choose.

Credentials, addresses and runs are never in the file. The connection `default` means the default AI connection.

## Labels

A field has a **name** and can have a **label**. The name is the key in the data: expressions, CSV and JSON files, the API and
corrections of an approval use it, and a label never changes it. The label is what people see in the form that starts a run,
in an approval and in the inputs, results and variables of a run. Without a label they see the name.

| Where the field is defined | Where its label is |
| --- | --- |
| Inputs of the workflow | `label` of the input in `config.inputs` |
| Fields that *Extract information* reads | `label` of the field in `config.fields` |
| Values of *Transform data*, *Human approval* and *Result* | `config.labels`: an object from the name to the label |
| Items of *Human approval* | `label` of the field in `config.itemFields` |
| Variables | `label` of the variable |

```json
{ "id": "read", "type": "ai.extract", "config": { "text": "{{ input.text }}",
    "fields": [{ "name": "dueDate", "label": "Due date", "type": "date", "required": true, "description": "Due date" }] } }
{ "id": "approve", "type": "human.approval", "config": { "title": "Approve the invoice",
    "data": { "due": "{{ steps.read.data.dueDate }}", "fee": "{{ steps.read.data.net * 0.02 }}" },
    "labels": { "fee": "Handling fee" } } }
```

A value that is passed on as it is keeps its label: `due` is shown as "Due date" above. This is so for a path, for `a ?? b`,
`c ? a : b` and `coalesce(a, b)`, and for all fields inside the value. A calculated value, such as `fee`, needs a label of its
own. A label in `config.labels` always comes first.

- A label is a text of at most 200 characters. It is the same in both languages of the user interface: write it in the
  language of those who use the workflow.
- Labels belong to the version of the workflow. A new label does not change runs and approvals that have already started.
- Labels are optional. A file without them works as before, and the `version` of the format is still 1.
- The API gives them as `labels` next to the data of a run and of an approval. The key is a path, for example `data.dueDate`.

## Deciding on items one by one

*Human approval* asks for one decision about everything. With `items` it asks for one about each object of a list, such as the
proposals of an assessment. The approver approves or rejects each one, can comment on it, and can correct the fields that
the step allows.

```json
{ "id": "approve", "type": "human.approval", "config": { "title": "Proposed actions",
    "items": "steps.proposals.items", "itemTitle": "title",
    "itemFields": [{ "name": "title", "label": "Action", "editable": true }, { "name": "plan", "editable": true },
      { "name": "severity", "label": "Severity" }] } }
```

- `itemTitle` names the field that is the heading of an item. Without it the field is `title`.
- `itemFields` gives the order, the labels and, with `editable`, what can be corrected. Other fields are shown after these, and
  the server refuses a change of them: a code, a severity or a source that the workflow gave is the one that goes on. A
  corrected value must be of the same kind as the one before it.
- At most 200 items. Every item must be an object, and `data` cannot have a field called `items`.

| Result | |
| --- | --- |
| `decision` | `approved` when at least one item is approved, otherwise `rejected`. The way out of the step follows it |
| `approvedItems` | The approved items with their corrections, in the form in which they came |
| `rejectedItems` | The rejected items as they came |
| `itemDecisions` | For each item `{ index, decision, comment, before }`, where `before` has the earlier values of the corrected fields |

When the time runs out, every item is rejected. A dry run approves every item. The approval keeps the list as it came beside the
decisions, so it can be read later who approved what and what was corrected.

## Editing a list as text

With `editable` an approver can correct the values of `data`. A list of objects is then a field of JSON, which few people want to
write. Give it as text instead, one on each line. The line break at the end gives the field several lines also when it is empty:

```json
"data": { "decisions": "{{ join(steps.read.data.decisions ?? [], \"\\n\") + \"\\n\" }}" }
```

`filter(split(steps.review.data.decisions, "\n"), trim(it) != "")` makes a list of it again. The step *Save a draft for another
application* reads such texts as they are. See [Drafts for Quotation Calculator and Meeting Minutes](business-suite-files.md).

## Settings of every step

| Setting | |
| --- | --- |
| `maxAttempts` | Attempts in all, 1–10 |
| `backoffSeconds` | The wait before the second attempt. It doubles after each one, up to an hour |
| `timeoutSeconds` | The time limit of one attempt. In a repeating step it is for one item |
| `onError` | `fail`, `branch` (continue from `error`) or `continue` |
| `forEach` | An expression that gives a list. The step does its work for each item, which it reads as `item` and `index`. The results are in `steps.<id>.items`, and their number in `count`. At most 1,000 items |

When AI items are [sent together](integrations.md#a-list-is-one-job) and some of them fail, `onError` as `branch` or `continue`
gives the next steps `items` with null in the failed places, and `failed`: a list of `{ index, code, message }`, where `index`
starts from 0. For example `filter(steps.each.items, it != null)` gives those that succeeded.

## Expressions

A text can have values between `{{` and `}}`. A setting of the kind `expression` is an expression as such.

| Name | |
| --- | --- |
| `input.<name>` | An input of the workflow |
| `steps.<id>.<result>` | A result of an earlier step. A step on a branch that was not taken gives null |
| `vars.<name>` | A variable |
| `item`, `index` | The current item of a repeating step |

```text
{{ steps.fields.data.total }}
{{ round(input.hours * 75, 2) }}
steps.check.valid && input.amount < 1000 ? "small" : "large"
join(map(steps.risks.open, "- " + it.title), "\n")
{ id: input.id, lines: filter(input.rows, it.amount > 0) }
```

- **Operators**: `+ - * / %`, `== != < <= > >=`, `&& || !`, `??`, `? :`, brackets, lists `[…]` and objects `{…}`.
- **Text**: `text lower upper trim length slice replace split join contains startsWith`
- **Numbers**: `number round abs sum min max average`
- **Lists**: `first last concat unique map filter find any all sortBy`. The last six evaluate their second argument for each
  item, as `it` and `index`.
- **Objects**: `keys merge json parseJson`
- **Dates**: `now today addDays daysBetween`, in UTC
- **Missing values**: `coalesce isEmpty`

A missing field gives null and not an error. `==` treats a number and the same number as text as equal, so `"5" == 5` is true. When a whole text is one
`{{ … }}`, its value keeps its type. There are no assignments, no functions of your own, and no way to JavaScript.
