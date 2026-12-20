// PDF: a Sqiril Copilot app with a screen. The Copilot reads, fills in and marks up PDFs with the tools; you open the same files in the viewer (ui/), mark
// them up and fill them in by hand, and watch the Copilot's changes appear, with Keep and Undo for each.
import pdf from './tools/pdf.js';
import { serveApp } from './sdk/index.js';
import app from '../app.json' with { type: 'json' };

await serveApp({ name: app.id, version: app.version, tools: pdf });
