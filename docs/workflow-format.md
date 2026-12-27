# The format of a workflow

**Export** in the menu of a workflow gives one JSON file, and **Import** makes a workflow of it on any installation. The
folder [examples/](../examples) has five of them in English and in Finnish, with invented files to run them with.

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
- **`requires`**: the names of the connections, agents, workflows, collections and tools that the workflow uses. When the
  other installation has one with the same name, the import uses it. Otherwise it tells what you have to choose.

Credentials, addresses and runs are never in the file. The connection `default` means the default AI connection.

## Settings of every step

| Setting | |
| --- | --- |
| `maxAttempts` | Attempts in all, 1–10 |
| `backoffSeconds` | The wait before the second attempt. It doubles after each one, up to an hour |
| `timeoutSeconds` | The time limit of one attempt |
| `onError` | `fail`, `branch` (continue from `error`) or `continue` |
| `forEach` | An expression that gives a list. The step does its work for each item, which it reads as `item` and `index`. The results are in `steps.<id>.items` |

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
