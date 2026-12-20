# PDF for Sqiril Copilot

Open PDFs in [Sqiril Copilot](https://github.com/devaraj764/SqirilCopilot), mark them up and fill them in yourself, and watch the Copilot do the same, with **Keep** and **Undo** for each change it makes. Nothing is uploaded: the app has no network access.

## What it does

**Files:** `.pdf` in the folders you give the app.

**In the viewer** (it opens in its own tab or window, from Apps or from *Open in PDF* on the Files page):

- Pages drawn as in the file, with a strip of page thumbnails, zoom (Ctrl + wheel too) and a page box. Text can be selected and copied.
- **Highlight:** choose the tool and a colour, then select text.
- **Note:** click the page and type a note (a sticky note, like Acrobat's).
- **Text:** click the page and type on it, for a PDF with no form.
- **Form:** the panel on the right lists the fields (boxes, ticks, drop-downs). Type in them, or click a field on the page. It is saved a moment later.
- **Your marks** lists what you added, each with Remove.
- **The Copilot's changes:** when the Copilot fills in or marks up the open file it appears within a couple of seconds, outlined on the page, with what it did, and you **Keep** or **Undo** each change.

**Tools for the Copilot** (each can be set to *Always allow* or *Ask every time* on the app's page):

| Tool | |
|---|---|
| `pdf_read` | the text of each page, a line per row with how far down the page it is |
| `pdf_fields` | the form fields, their kind, page, value and choices |
| `pdf_fill` | fill fields in |
| `pdf_mark` | highlight words (`find`), leave a note, or type on the page (by `near` a label, or by x and y) |
| `pdf_marks`, `pdf_remove_marks` | list and remove the marks Sqiril made |
| `pdf_changes`, `pdf_undo`, `pdf_keep` | the Copilot's changes waiting for you, and what to do with each |
| `pdfs_list`, `pdf_open`, `pdf_version`, `pdf_save` | used by the viewer |

Pages count from 1. Positions are points from the left and the top of the page.

## What it keeps and what it does not do

- The text, pictures and fonts already in the PDF are never changed: only form fields and the marks above are written. Every change is kept in `Sqiril undo`, so Undo puts back the very same file.
- It does **not** edit the existing text of a PDF (a PDF has no paragraphs to edit), and does not merge, split or reorder pages: that stays with [File tools](https://github.com/devaraj764/sqiril-file-tools).
- Typed text is Latin letters only (the PDF's standard font); other characters show as `?`, and the Copilot is told.
- A highlight found by words (`find`) is placed by estimating where each letter is, so it can be off by a letter; one you make by selecting text is exact. It must lie on one line.
- Password-protected PDFs cannot be opened. A scan has no text to find or select; you can still add notes and text.
- Pictures stored as JPEG 2000 or JBIG2 are not drawn, and fonts that are not inside the file are drawn with the computer's own. Very large PDFs (over 24 MB) are not opened.

## Who does what

| | This app | [File tools](https://github.com/devaraj764/sqiril-file-tools) |
|---|---|---|
| Job | Working inside one PDF, by you and by the Copilot, with a screen | Work on files and folders in the background, no screen |
| Examples | Highlight, note, type on a page, fill a form | Find, copy, move, rename; join, split, rotate PDFs; convert; zip |

## Built on

[pdf.js](https://github.com/mozilla/pdf.js) (Apache-2.0) draws the pages and reads their text; [pdf-lib](https://github.com/Hopding/pdf-lib) (MIT) fills forms and writes the marks. Both are bundled: the app needs nothing installed. Its code runs in Sqiril's sandbox, and its screen in a sandboxed frame.

## Build and test

```
npm install
npm run check      # builds dist/ and release/, runs the tests
npm run e2e        # the real Sqiril and headless Chrome: SQIRIL_REPO=<Sqiril Copilot checkout, built> CHROME=<path of Chrome>
```

`npm run build` writes `release/pdf-<version>.zip` and its entry for the Sqiril apps list. Pushing a `v<version>` tag runs the release workflow, which publishes it.

## Licence

MIT.
