# n8n-nodes-boringkit

An [n8n](https://n8n.io) community node for [BoringKit](https://boringkit.com). It runs PDF, image, CSV, XLSX and business document tools on BoringKit servers in one step and returns the result as binary data.

## Requirements

* A BoringKit account on the 14 day trial or on Pro, with a verified email. The trial needs no card and includes 40 cloud files in total, up to 25 MB each. Pro includes 3,000 cloud files per month.
* An API key with the `jobs:read` and `jobs:write` scopes.

Files you send are processed on BoringKit servers. Inputs are deleted after 1 hour and outputs after 24 hours. Each input file or text request uses 1 cloud file from your plan.

## Installation

In n8n, open **Settings**, then **Community Nodes**, select **Install** and enter `n8n-nodes-boringkit`. See the [n8n community node guide](https://docs.n8n.io/integrations/community-nodes/installation/).

## Credentials

1. Sign in at [boringkit.com](https://boringkit.com) and create an API key in your account.
2. In n8n, create a **BoringKit API** credential and paste the key.
3. Keep the default **Base URL**, `https://api.arconath.com/boringkit/v1`.

## Operations

| Resource | Operations |
| --- | --- |
| PDF | Compress, Extract PDF Text, Fill PDF Form Mail Merge, Merge PDFs, PDF to Images, Split, Visual Compare 2 PDFs, Watermark |
| Spreadsheet | Excel XLSX to CSV, CSV to Excel XLSX, Clean CSV, Reconcile 2 CSVs |
| Image | Compress |
| Invoice | Generate Invoice PDF |
| Any Tool | Run any published tool by its slug |

## Usage

* **Binary Property Name** is the binary property of the incoming item that holds your file, usually `data`.
* **Merge PDFs**, **Reconcile 2 CSVs**, **Visual Compare 2 PDFs** and **Fill PDF Form Mail Merge** need several files on the same item. List them separated by commas, for example `file1,file2`. If each file is on its own item, combine the items first, for example with the Aggregate node.
* **Clean CSV**, **CSV to Excel XLSX** and **Run Any BoringKit Tool** also take text. Choose it under **Input Mode**.
* **Generate Invoice PDF** has a field for each part of the invoice. Choose **JSON Text** under **Input Mode** when the number of line items varies; the invoice template shows every field.
* Each operation shows its own fields. The ones it needs, such as **Key Column** for Reconcile 2 CSVs, are on the main form. The rest, such as **Compression Level**, are under **Additional Options**.
* **Run Any BoringKit Tool** takes its settings under **Tool Options**, each with a name, a type and a value. The [API documentation](https://boringkit.com/api/docs) lists them for each tool.
* **Output Binary Property**, under **Additional Options**, names where the result is stored.
* **Idempotency Key**, under **Additional Options**, can be left out. The node then uses a key that stays the same across Retry On Fail attempts, so a retry does not charge twice.

A field that is empty, or whose expression finds no value, stops the run before a file is sent. When BoringKit is busy the node waits and tries again. If a job itself fails, its cloud files are returned and Retry On Fail gives the same answer: correct the file or options, then run the workflow again.

The output item also contains `toolSlug`, `jobId`, `costUnits`, `filename`, `contentType`, `byteLength` and, for text results up to 256 KB, `textPreview`. For a longer text `textPreviewOmitted` is `true`; read it from the binary property, for example with the Extract From File node.

## Example workflows

Import a file from the [templates](templates) folder with **Import from File** in n8n, then add your credentials and replace the example URLs.

| Template | What it does |
| --- | --- |
| [webhook-merge-compress-pdf.json](templates/webhook-merge-compress-pdf.json) | Receives several PDFs, merges and compresses them, and returns the result |
| [email-attachment-pdf-to-text.json](templates/email-attachment-pdf-to-text.json) | Extracts text from a PDF email attachment |
| [csv-reconcile-daily-report.json](templates/csv-reconcile-daily-report.json) | Compares two CSV exports every day |
| [xlsx-to-csv-clean-pipeline.json](templates/xlsx-to-csv-clean-pipeline.json) | Converts a workbook to CSV and cleans it |
| [generate-invoice-pdf-and-store.json](templates/generate-invoice-pdf-and-store.json) | Builds an invoice PDF and stores it in S3 compatible storage |

## Upgrading from 0.1

Version 0.2 replaces the **Options (JSON)** field with a field for each setting. A BoringKit node added with 0.1 stops with a message instead of running without its settings: delete it, add the node again and set its options.

## Development

```sh
npm ci --ignore-scripts
npm run lint
npm test
```

## Releases

Every release is published by GitHub Actions with an npm provenance statement. Set the version in `package.json` and `package-lock.json`, merge to `main`, then push a tag with the same number, for example `0.2.0`.

## Support

Email support@boringkit.com or open an issue in this repository.

## License

[MIT](LICENSE)
