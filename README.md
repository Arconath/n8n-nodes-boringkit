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

* **Input Mode** chooses between binary files from the incoming item and inline text, CSV or JSON.
* **Binary Property Name(s)** takes one name or a list separated by commas, for example `file1,file2`.
* **Options (JSON)** passes settings to the tool, for example `{"level":"balanced"}` for PDF compression. The [API documentation](https://boringkit.com/api/docs) lists the options for each tool.
* **Output Binary Property** names where the result is stored.
* **Idempotency Key** can stay blank. The node then uses a key that stays the same across Retry On Fail attempts, so a retry does not charge twice.

The output item also contains `toolSlug`, `jobId`, `costUnits`, `filename`, `contentType`, `byteLength` and, for small text results, `textPreview`.

## Example workflows

Import a file from the [templates](templates) folder with **Import from File** in n8n, then add your credentials and replace the example URLs.

| Template | What it does |
| --- | --- |
| [webhook-merge-compress-pdf.json](templates/webhook-merge-compress-pdf.json) | Receives two PDFs, merges and compresses them, and returns the result |
| [email-attachment-pdf-to-text.json](templates/email-attachment-pdf-to-text.json) | Extracts text from a PDF email attachment |
| [csv-reconcile-daily-report.json](templates/csv-reconcile-daily-report.json) | Compares two CSV exports every day |
| [xlsx-to-csv-clean-pipeline.json](templates/xlsx-to-csv-clean-pipeline.json) | Converts a workbook to CSV and cleans it |
| [generate-invoice-pdf-and-store.json](templates/generate-invoice-pdf-and-store.json) | Builds an invoice PDF and stores it in S3 compatible storage |

## Development

```sh
npm ci --ignore-scripts
npm run lint
npm test
```

## Releases

Every release is published by GitHub Actions with an npm provenance statement. Set the version in `package.json` and `package-lock.json`, merge to `main`, then push a tag with the same number, for example `0.1.1`.

## Support

Email support@boringkit.com or open an issue in this repository.

## License

[MIT](LICENSE)
