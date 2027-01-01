# Drafts for Quotation Calculator and Meeting Minutes

Two templates end in a file that another application can open:

| Template | File | Application that opens it |
| --- | --- | --- |
| Quotation draft for Quotation Calculator | `business-suite/quotation-draft` | [Quotation Calculator](https://github.com/JSP-IT/quotation-calculator) |
| Minutes for Meeting Minutes | `business-suite/meeting-minutes-draft` | [Meeting Minutes](https://github.com/JSP-IT/meeting-minutes) |

**Both applications are optional.** They belong to Business Suite, which is another collection: nothing here needs them, and they
do not need this application. There is no connection between them and no setting. A person downloads the file here and opens it
there. Nothing comes back. The receiving version has to know the file: its own documentation tells.

The ordinary template *Quotation draft*, which calculates a price and makes a PDF, needs no other application.

## From a request or notes to a file

1. Make a workflow from the template, publish it and start it with the text of a request or with the notes of a meeting.
2. The AI proposes the content. It can be wrong, and it can leave things out. If it gives no usable answer at all, the run goes on
   with empty fields.
3. A person compares the proposal with the original text, corrects it and approves it. Each list is a field with one on each line,
   so lines can be added and removed.
4. The step *Save a draft for another application* checks the content. When something does not fit the file, it asks a person to
   correct it and tells what is wrong, for example `Row 2, quantity: a number over 0 and at most 1000000, such as 40 or 1.5 (now: many)`.
   It asks again until everything fits or the person rejects. **A file that breaks the format is never made.**
5. Download the file from the run or from *Documents*. Before anything is saved in the other application, a person checks it there.

A rejection makes no file and tells the operators. A dry run makes no file either, because nobody has checked the content. It tells
what would have to be corrected.

**There are no prices in a quotation draft.** The model proposes the work and the quantities, and a person gives the prices in
Quotation Calculator. The file has no field for a price, a sum of money is refused as a unit, and a price in a row that a workflow
gives as an object is left out. Nothing looks for prices inside the descriptions, so read them.

## How a line is read

| List | A line | Example |
| --- | --- | --- |
| Rows | `description; quantity; unit` | `Training of the staff; 2.5; h` |
| Topics | `heading: notes` | `New packing line: It handled 1,200 parcels` |
| Actions | `what to do; who; by which day` | `Ask for the order numbers; Mikko Example; 2027-01-20` |
| Participants, decisions | The whole line | `Aino Example` |

- A dash at the beginning of a line and empty lines are left out. In an action, the person and the day can be missing.
- A day can be `2027-01-20` or `20.1.2027`. Other ways, such as "next Friday", are for a person to correct.
- A quantity can have a comma or a point, and spaces between the thousands. When the language of the step is English, `1,200`
  could be a thousand or a little over one, so the step asks. Write `1200` or `1.2`.
- Hours (`h`, `hour`, `tunti` and the like) become the kind `hour` and every other unit the kind `unit`. A row that a workflow gives
  as an object can tell its `kind` itself.
- Extra spaces, control characters and invisible marks that turn the direction of a text are removed.

## The files

JSON in UTF-8, at most 1 MB. Both begin in the same way:

| Field | Rules |
| --- | --- |
| `format` | `business-suite/quotation-draft` or `business-suite/meeting-minutes-draft` |
| `version` | The whole number `1` |
| `source` | `ai-workflow-toolkit` |
| `exportedAt` | When the file was made, in UTC, such as `2027-01-15T09:30:00Z` |
| `id` | The id of the run: 1–80 of `A-Z a-z 0-9 _ . : -`. One draft has one id, so the receiver notices when the same one comes again. When one workflow makes two files of the same kind, the id of the step is added to it |

### Quotation draft

```json
{
  "format": "business-suite/quotation-draft", "version": 1, "source": "ai-workflow-toolkit",
  "exportedAt": "2027-01-15T09:30:00Z", "id": "01a2d2ae-24a3-7e3a-a608-aedf9b08b2d3",
  "title": "Website with online orders",
  "customer": "Green Valley Bakery",
  "description": "A new website with online orders for the bakery.",
  "deadline": "2027-02-26",
  "rows": [
    { "description": "Design and building of the website", "kind": "hour", "quantity": "40", "unit": "h" },
    { "description": "Logo on the front page", "kind": "unit", "quantity": "1", "unit": "pcs" }
  ]
}
```

| Field | Rules |
| --- | --- |
| `title` | 1–200 characters on one line |
| `customer` | 0–200 characters on one line. Only a name: the person chooses the customer in Quotation Calculator |
| `description` | 0–4000 characters, can have line breaks |
| `deadline` | `YYYY-MM-DD` or `null` |
| `rows` | 1–100 rows |
| `description` of a row | 1–300 characters on one line |
| `kind` | `hour` or `unit` |
| `quantity` | A decimal number as text, over 0 and at most 1000000, with a point and at most 3 decimals |
| `unit` | 1–20 characters on one line |

### Draft of meeting minutes

```json
{
  "format": "business-suite/meeting-minutes-draft", "version": 1, "source": "ai-workflow-toolkit",
  "exportedAt": "2027-01-15T09:30:00Z", "id": "01a2d2ae-24a3-7e3a-a608-aedf9b08b2d4",
  "title": "Production meeting", "date": "2027-01-14",
  "summary": "The new packing line was taken into use.",
  "participants": ["Aino Example", "Mikko Example"],
  "topics": [{ "title": "New packing line", "notes": "It handled 1,200 parcels on the first day." }],
  "decisions": ["The evening shift is decided next week."],
  "actions": [{ "title": "Ask for the order numbers", "assignee": "Mikko Example", "dueOn": "2027-01-20" }]
}
```

| Field | Rules |
| --- | --- |
| `title` | 1–200 characters on one line |
| `date` | `YYYY-MM-DD` or `null` |
| `summary` | 0–4000 characters, can have line breaks |
| `participants` | 0–100 names of 1–120 characters. The same name is there once |
| `topics` | 0–50: `title` of 1–200 characters on one line and `notes` of 0–8000 |
| `decisions` | 0–50 texts of 1–1000 characters |
| `actions` | 0–50: `title` of 1–300 characters on one line, `assignee` of 0–120, and `dueOn`, a day or `null` |

There is at least one topic, decision or action. Names are only texts: the person connects them to people in Meeting Minutes.

## In a workflow of your own

```json
{ "id": "save", "type": "draft.save", "config": { "format": "quotation-draft", "fileName": "quotation-draft", "language": "en",
    "data": { "title": "{{ steps.review.data.title }}", "rows": "{{ steps.review.data.rows }}" } } }
```

- **Put a *Human approval* before the step.** The step itself asks a person only when something does not fit.
- `data` has the names of the fields above, from `title` on. A list can be a text with one on each line, a list of such lines or a
  list of objects with the fields of the file. Line breaks in the notes of a topic stay only when the topics are objects.
- A name that the file does not have, such as `price`, stops the run. An unknown field inside an object of a list is left out.
- `language` is the language in which the step tells what is wrong, and `role` tells who may correct it.
