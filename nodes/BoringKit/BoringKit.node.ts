import { createHash } from 'crypto';
import {
  NodeApiError,
  NodeConnectionTypes,
  NodeOperationError,
  type IDataObject,
  type IExecuteFunctions,
  type INode,
  type INodeExecutionData,
  type INodeType,
  type INodeTypeDescription,
  type JsonObject,
} from 'n8n-workflow';
import {
  BoringKitApiError,
  DEFAULT_BASE_URL,
  runBoringKitTool,
  type BoringKitFileInput,
} from './client';

const MAX_TEXT_PREVIEW_BYTES = 256 * 1024;

const EXT_BY_MIME_TYPE: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/avif': 'avif',
  'image/heic': 'heic',
  'text/csv': 'csv',
  'text/tab-separated-values': 'tsv',
  'application/json': 'json',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/zip': 'zip',
  'text/plain': 'txt',
};

function deriveFallbackFileName(
  propertyName: string,
  fileExtension?: string,
  mimeType?: string,
): string {
  const sanitizedExt =
    typeof fileExtension === 'string'
      ? fileExtension.trim().replace(/^\.+/, '').toLowerCase()
      : '';
  if (sanitizedExt && /^[a-z0-9]{1,16}$/.test(sanitizedExt)) {
    return `${propertyName}.${sanitizedExt}`;
  }
  const normalizedMime =
    typeof mimeType === 'string' ? mimeType.split(';')[0].trim().toLowerCase() : '';
  const mimeExt = normalizedMime ? EXT_BY_MIME_TYPE[normalizedMime] : undefined;
  return `${propertyName}.${mimeExt || 'bin'}`;
}

function isTextPreviewable(contentType: string): boolean {
  const normalized = contentType.split(';')[0].trim().toLowerCase();
  return (
    normalized.startsWith('text/') ||
    normalized === 'application/json' ||
    normalized === 'application/xml' ||
    normalized === 'application/yaml' ||
    normalized === 'application/x-yaml' ||
    normalized === 'image/svg+xml'
  );
}

/**
 * Stable across Retry On Fail attempts, distinct per execution, workflow, node,
 * loop run and item, so a retry replays the first job instead of charging again.
 */
function deriveIdempotencyKey(context: IExecuteFunctions, itemIndex: number): string | undefined {
  const executionId = context.getExecutionId();
  if (!executionId) {
    return undefined;
  }
  const node = context.getNode();
  const identity = [
    context.getInstanceId(),
    context.getWorkflow().id,
    executionId,
    node.id || node.name,
    context.getWorkflowDataProxy(itemIndex).$runIndex,
    itemIndex,
  ];
  return `n8n-${createHash('sha256').update(JSON.stringify(identity)).digest('hex')}`;
}

function parseOptionsJson(node: INode, raw: unknown, itemIndex: number): Record<string, unknown> {
  if (raw === undefined || raw === null || raw === '') {
    return {};
  }
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) {
      return {};
    }
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      throw new NodeOperationError(
        node,
        `Invalid Options JSON: ${err instanceof Error ? err.message : String(err)}`,
        { itemIndex },
      );
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new NodeOperationError(
      node,
      'Options JSON must be a JSON object (for example, {"level":"balanced"}).',
      { itemIndex },
    );
  }
  return parsed as Record<string, unknown>;
}

export class BoringKit implements INodeType {
  description: INodeTypeDescription = {
    displayName: 'BoringKit',
    name: 'boringKit',
    icon: { light: 'file:boringkit.svg', dark: 'file:boringkit.dark.svg' },
    group: ['transform'],
    version: 1,
    subtitle:
      '={{$parameter["operation"] === "custom" ? $parameter["customToolSlug"] : $parameter["operation"]}}',
    description:
      'Run deterministic BoringKit PDF, image, CSV/XLSX, and business document tools in one API call',
    defaults: {
      name: 'BoringKit',
    },
    inputs: [NodeConnectionTypes.Main],
    outputs: [NodeConnectionTypes.Main],
    usableAsTool: true,
    credentials: [
      {
        name: 'boringKitApi',
        required: true,
      },
    ],
    properties: [
      {
        displayName: 'Resource',
        name: 'resource',
        type: 'options',
        noDataExpression: true,
        default: 'pdf',
        options: [
          { name: 'Any Tool', value: 'any' },
          { name: 'Image', value: 'image' },
          { name: 'Invoice', value: 'invoice' },
          { name: 'PDF', value: 'pdf' },
          { name: 'Spreadsheet', value: 'spreadsheet' },
        ],
      },
      {
        displayName: 'Operation',
        name: 'operation',
        type: 'options',
        noDataExpression: true,
        default: 'compress-pdf',
        displayOptions: {
          show: {
            resource: ['pdf'],
          },
        },
        options: [
          {
            name: 'Compress',
            value: 'compress-pdf',
            description: 'Compress a PDF file while preserving readability',
            action: 'Compress PDF',
          },
          {
            name: 'Extract PDF Text',
            value: 'pdf-to-text',
            description: 'Extract plain text from a PDF document',
            action: 'Extract PDF text',
          },
          {
            name: 'Fill PDF Form Mail Merge',
            value: 'pdf-form-mail-merge',
            description: 'Fill a PDF form once for each row of CSV or JSON data',
            action: 'Fill PDF form mail merge',
          },
          {
            name: 'Merge PDFs',
            value: 'merge-pdf',
            description: 'Merge two or more PDF files into one document',
            action: 'Merge PDF files',
          },
          {
            name: 'PDF to Images',
            value: 'pdf-to-images',
            description: 'Render PDF pages to PNG or JPEG images',
            action: 'Convert PDF to images',
          },
          {
            name: 'Split',
            value: 'split-pdf',
            description: 'Split a PDF into separate page ranges or files',
            action: 'Split PDF',
          },
          {
            name: 'Visual Compare 2 PDFs',
            value: 'pdf-visual-compare',
            description: 'Visually compare two PDF documents page by page',
            action: 'Compare two PDF files visually',
          },
          {
            name: 'Watermark',
            value: 'watermark-pdf',
            description: 'Apply a text watermark to PDF pages',
            action: 'Watermark PDF',
          },
        ],
      },
      {
        displayName: 'Operation',
        name: 'operation',
        type: 'options',
        noDataExpression: true,
        default: 'csv-cleaner',
        displayOptions: {
          show: {
            resource: ['spreadsheet'],
          },
        },
        options: [
          {
            name: 'Excel XLSX to CSV',
            value: 'xlsx-to-csv',
            description: 'Convert an Excel XLSX workbook to CSV',
            action: 'Convert XLSX to CSV',
          },
          {
            name: 'CSV to Excel XLSX',
            value: 'csv-to-xlsx',
            description: 'Convert CSV data into a formatted Excel XLSX workbook',
            action: 'Convert CSV to XLSX',
          },
          {
            name: 'Clean CSV',
            value: 'csv-cleaner',
            description: 'Trim whitespace, normalize rows, and clean CSV files',
            action: 'Clean CSV',
          },
          {
            name: 'Reconcile 2 CSVs',
            value: 'csv-reconcile',
            description: 'Compare and reconcile two CSV files by key columns',
            action: 'Reconcile two CSV files',
          },
        ],
      },
      {
        displayName: 'Operation',
        name: 'operation',
        type: 'options',
        noDataExpression: true,
        default: 'compress-image',
        displayOptions: {
          show: {
            resource: ['image'],
          },
        },
        options: [
          {
            name: 'Compress',
            value: 'compress-image',
            description: 'Compress PNG, JPEG, or WebP images deterministically',
            action: 'Compress image',
          },
        ],
      },
      {
        displayName: 'Operation',
        name: 'operation',
        type: 'options',
        noDataExpression: true,
        default: 'invoice-generator',
        displayOptions: {
          show: {
            resource: ['invoice'],
          },
        },
        options: [
          {
            name: 'Generate Invoice PDF',
            value: 'invoice-generator',
            description: 'Generate a clean PDF invoice from structured JSON',
            action: 'Generate invoice PDF',
          },
        ],
      },
      {
        displayName: 'Operation',
        name: 'operation',
        type: 'options',
        noDataExpression: true,
        default: 'custom',
        displayOptions: {
          show: {
            resource: ['any'],
          },
        },
        options: [
          {
            name: 'Run Any BoringKit Tool',
            value: 'custom',
            description: 'Run any published BoringKit tool by its slug',
            action: 'Run any tool',
          },
        ],
      },
      {
        displayName: 'Custom Tool Slug',
        name: 'customToolSlug',
        type: 'string',
        default: '',
        required: true,
        placeholder: 'e.g. csv-to-json',
        description: 'Slug of any published BoringKit tool (for example, resize-image)',
        displayOptions: {
          show: {
            operation: ['custom'],
          },
        },
      },
      {
        displayName: 'Input Mode',
        name: 'inputMode',
        type: 'options',
        default: 'binary',
        description: 'Whether to send binary file(s) from the incoming item or inline text/JSON/CSV',
        options: [
          {
            name: 'Binary File(s)',
            value: 'binary',
            description: 'Read one or more files from the item binary data',
          },
          {
            name: 'Text / JSON / CSV',
            value: 'text',
            description: 'Send inline text, CSV, or JSON payload',
          },
        ],
      },
      {
        displayName: 'Binary Property Name(s)',
        name: 'binaryPropertyNames',
        type: 'string',
        default: 'data',
        placeholder: 'e.g. data or pdf1,pdf2',
        description:
          'Binary property name(s) on the input item, separated by commas (for example, "data" or "file1,file2")',
        displayOptions: {
          show: {
            inputMode: ['binary'],
          },
        },
      },
      {
        displayName: 'Text Input',
        name: 'textInput',
        type: 'string',
        typeOptions: {
          rows: 6,
        },
        default: '',
        description:
          'Inline text, CSV, or JSON for tools that accept text, such as csv-cleaner, csv-to-xlsx, invoice-generator, or custom tools',
        displayOptions: {
          show: {
            inputMode: ['text'],
          },
        },
      },
      {
        displayName: 'Options (JSON)',
        name: 'optionsJson',
        type: 'json',
        default: '{}',
        description: 'JSON object of options for the selected tool, passed to BoringKit',
      },
      {
        displayName: 'Output Binary Property',
        name: 'outputBinaryPropertyName',
        type: 'string',
        default: 'data',
        description: 'Name of the binary property where the BoringKit output file will be stored',
      },
      {
        displayName: 'Idempotency Key',
        name: 'idempotencyKey',
        type: 'string',
        default: '',
        description:
          'Leave blank to use a key that stays the same across Retry On Fail attempts and differs per execution, loop run and item. A custom key must be unique per intended job.',
      },
    ],
  };

  async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
    const items = this.getInputData();
    const credentials = await this.getCredentials<{
      apiKey?: string;
      baseUrl?: string;
    }>('boringKitApi');

    const apiKey = typeof credentials.apiKey === 'string' ? credentials.apiKey.trim() : '';
    const baseUrl =
      typeof credentials.baseUrl === 'string' && credentials.baseUrl.trim()
        ? credentials.baseUrl.trim()
        : DEFAULT_BASE_URL;

    const returnData: INodeExecutionData[] = [];

    for (let itemIndex = 0; itemIndex < items.length; itemIndex += 1) {
      try {
        const operation = String(this.getNodeParameter('operation', itemIndex, 'compress-pdf')).trim();
        const toolSlug =
          operation === 'custom'
            ? String(this.getNodeParameter('customToolSlug', itemIndex, '')).trim()
            : operation;

        if (!toolSlug) {
          throw new NodeOperationError(
            this.getNode(),
            'Custom Tool Slug is required when Operation is set to "custom".',
            { itemIndex },
          );
        }

        const inputMode = String(this.getNodeParameter('inputMode', itemIndex, 'binary')).trim();
        const options = parseOptionsJson(
          this.getNode(),
          this.getNodeParameter('optionsJson', itemIndex, '{}'),
          itemIndex,
        );
        const outputBinaryPropertyName =
          String(this.getNodeParameter('outputBinaryPropertyName', itemIndex, 'data')).trim() || 'data';
        const idempotencyKey = String(
          this.getNodeParameter('idempotencyKey', itemIndex, ''),
        ).trim();

        let files: BoringKitFileInput[] | undefined;
        let text: string | undefined;

        if (inputMode === 'text') {
          text = String(this.getNodeParameter('textInput', itemIndex, ''));
        } else {
          const rawBinaryNames = String(
            this.getNodeParameter('binaryPropertyNames', itemIndex, 'data'),
          );
          const propertyNames = rawBinaryNames
            .split(',')
            .map((name) => name.trim())
            .filter(Boolean);

          if (propertyNames.length === 0) {
            throw new NodeOperationError(
              this.getNode(),
              'Binary Property Name(s) must specify at least one binary property.',
              { itemIndex },
            );
          }

          const itemBinary = items[itemIndex]?.binary;
          files = [];
          for (const propertyName of propertyNames) {
            const binaryMeta = itemBinary?.[propertyName];
            if (!binaryMeta) {
              throw new NodeOperationError(
                this.getNode(),
                `Binary property "${propertyName}" was not found on item ${itemIndex}.`,
                { itemIndex },
              );
            }
            const buffer = await this.helpers.getBinaryDataBuffer(itemIndex, propertyName);
            const resolvedFileName =
              typeof binaryMeta.fileName === 'string' && binaryMeta.fileName.trim()
                ? binaryMeta.fileName.trim()
                : deriveFallbackFileName(propertyName, binaryMeta.fileExtension, binaryMeta.mimeType);
            files.push({
              buffer,
              fileName: resolvedFileName,
              mimeType: binaryMeta.mimeType || 'application/octet-stream',
            });
          }
        }

        const result = await runBoringKitTool({
          baseUrl,
          apiKey,
          slug: toolSlug,
          text,
          files,
          options,
          idempotencyKey: idempotencyKey || deriveIdempotencyKey(this, itemIndex),
        });

        const binaryData = await this.helpers.prepareBinaryData(
          result.buffer,
          result.filename,
          result.contentType,
        );

        const json: IDataObject = {
          toolSlug: result.toolSlug,
          jobId: result.jobId,
          costUnits: result.costUnits,
          filename: result.filename,
          contentType: result.contentType,
          byteLength: result.buffer.byteLength,
        };

        if (
          isTextPreviewable(result.contentType) &&
          result.buffer.byteLength <= MAX_TEXT_PREVIEW_BYTES
        ) {
          json.textPreview = result.buffer.toString('utf8');
        }

        returnData.push({
          json,
          binary: {
            [outputBinaryPropertyName]: binaryData,
          },
          pairedItem: {
            item: itemIndex,
          },
        });
      } catch (err) {
        if (this.continueOnFail()) {
          const errorJson: IDataObject = {
            error: err instanceof Error ? err.message : String(err),
          };
          if (err instanceof BoringKitApiError) {
            if (err.code) errorJson.code = err.code;
            if (err.status !== undefined) errorJson.status = err.status;
            if (err.jobId) errorJson.jobId = err.jobId;
          }
          returnData.push({
            json: errorJson,
            pairedItem: {
              item: itemIndex,
            },
          });
          continue;
        }
        if (err instanceof BoringKitApiError && err.status !== undefined) {
          throw new NodeApiError(this.getNode(), { message: err.message } as JsonObject, {
            itemIndex,
            message: err.message,
            httpCode: String(err.status),
          });
        }
        throw new NodeOperationError(this.getNode(), err as Error, { itemIndex });
      }
    }

    return [returnData];
  }
}
