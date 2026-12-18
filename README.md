# PDF for Sqiril Copilot

A PDF app for [Sqiril Copilot](https://github.com/devaraj764/SqirilCopilot): read, mark up, fill in and sign PDFs, with the Copilot finding and filling the parts you ask for.

## What it will do

**Files:** `.pdf`.

**Tools for the Copilot** (planned, names may change):

- `pdf_read`: the text of each page, with positions, so the Copilot can point at what it means
- `pdf_fields`: the form fields and their values; `pdf_fill`: fill them in
- `pdf_annotate`: highlights and comments where you ask

**Your control:**

- Filled fields and marks are shown before saving
- **Undo** for each Copilot turn
- Saving makes a copy unless you say to replace the file

**Built on:** [pdf.js](https://github.com/mozilla/pdf.js) (Apache-2.0) to show pages, [pdf-lib](https://github.com/Hopding/pdf-lib) (MIT) for forms, annotations and saving. Retyping text inside a PDF is not planned.

## Who does what

| | This app | [File tools](https://github.com/devaraj764/sqiril-file-tools) |
|---|---|---|
| Job | Editing inside one document, by you and by the Copilot, with a screen | Work on files and folders in the background, no screen |
| Examples | Highlight and comment, fill a form, sign, redact | Find, copy, move, rename, delete; make a new file from a request; convert between formats; PDF pages; pictures; zip |
| Your control | You see each Copilot change, keep it or undo it, and edit by hand | Changes are saved as a copy unless you say otherwise; anything that changes a file asks first |

Editing tools that File tools has today for these files (none: joining, splitting, rotating and picking pages stay in File tools, because they work on whole files) move here when this app ships.

## Status

Planned. Nothing here is installable yet, and the app is not on Sqiril's apps list.

It needs two things first:

1. **App screens in Sqiril Copilot**, so an app can show its editor in Sqiril's window (in a sandboxed frame) and its tools can act on the open document.
2. **[sqiril-app-sdk](https://github.com/devaraj764/sqiril-app-sdk)**, the shared code every Sqiril app uses: the folder rules, safe saving, a snapshot and undo for every Copilot turn, and the link between the editor screen and the Copilot.

## Licence

MIT, unless a part it is built on needs otherwise; that will be decided before the first release.
