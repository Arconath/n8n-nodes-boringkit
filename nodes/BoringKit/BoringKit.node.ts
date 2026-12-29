import { createHash } from 'crypto';
import {
  NodeApiError,
  NodeConnectionTypes,
  NodeOperationError,
  type IBinaryData,
  type IDataObject,
  type IExecuteFunctions,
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
import { checkFileCount, effectiveInputMode, inputProperties, readTextInput } from './input';
import { buildInvoice, checkInvoiceJson, invoiceProperties } from './invoice';
import { readAdditionalOptions, readToolOptions, toolOptionProperties } from './options';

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

/** The extension of a file, from n8n's own metadata. */
function knownExtension(fileExtension?: string, mimeType?: string): string | undefined {
  const extension = String(fileExtension ?? '').trim().replace(/^\.+/, '').toLowerCase();
  if (/^[a-z0-9]{1,16}$/.test(extension)) return extension;
  return EXT_BY_MIME_TYPE[String(mimeType ?? '').split(';')[0].trim().toLowerCase()];
}

/**
 * BoringKit recognises files by their extension, but a download from a URL such
 * as /files/123 has none, and "invoice.2027" only looks as if it had one.
 */
function fileNameWithType(file: IBinaryData, propertyName: string, toolSlug: string): string {
  const name = String(file.fileName ?? '').trim();
  const extension = knownExtension(file.fileExtension, file.mimeType);
  if (!name) return `${propertyName}.${extension ?? 'bin'}`;
  // File Renamer works on the names themselves.
  const complete = /\.(?=[a-z0-9]*[a-z])[a-z0-9]{1,16}$/i.test(name) || toolSlug === 'file-renamer';
  return complete || !extension ? name : `${name}.${extension}`;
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

export class BoringKit implements INodeType {
  description: INodeTypeDescription = {
    displayName: 'BoringKit',
    name: 'boringKit',
    icon: { light: 'file:boringkit.svg', dark: 'file:boringkit.dark.svg' },
    group: ['transform'],
    // 0.1 nodes kept their settings in one JSON field that this version no longer has.
    version: 2,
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
            description: 'Fill one PDF form once for each row of a CSV file',
            action: 'Fill PDF form mail merge',
          },
          {
            name: 'Merge PDFs',
            value: 'merge-pdf',
            description: 'Merge two or more PDF files from the same item into one document',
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
            description: 'Compare and reconcile two CSV files by a key column',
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
            description: 'Generate a clean PDF invoice from fields or JSON',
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
      ...inputProperties,
      ...invoiceProperties,
      ...toolOptionProperties,
    ],
  };

  async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
    // Running such a node would silently ignore its settings, so stop before any file is sent.
    if (this.getNode().typeVersion < 2) {
      throw new NodeOperationError(
        this.getNode(),
        'This BoringKit node was added with version 0.1 of the package. Delete it and add the BoringKit node again to set its options.',
      );
    }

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

        const inputMode = effectiveInputMode(
          operation,
          this.getNodeParameter('inputMode', itemIndex, ''),
        );
        const options = readToolOptions(this, operation, itemIndex);
        const additionalOptions = this.getNodeParameter(
          'additionalOptions',
          itemIndex,
          {},
        ) as IDataObject;
        const outputBinaryPropertyName =
          String(additionalOptions.outputBinaryPropertyName ?? 'data').trim() || 'data';
        const idempotencyKey = String(additionalOptions.idempotencyKey ?? '').trim();

        let files: BoringKitFileInput[] | undefined;
        let text: string | undefined;

        if (inputMode === 'fields') {
          text = buildInvoice(
            (name) => this.getNodeParameter(name, itemIndex, undefined),
            readAdditionalOptions(this, operation, itemIndex),
          );
        } else if (inputMode === 'text') {
          const isInvoice = operation === 'invoice-generator';
          text = readTextInput(
            this.getNodeParameter('textInput', itemIndex, ''),
            isInvoice ? 'Invoice JSON' : 'Text Input',
          );
          if (isInvoice) checkInvoiceJson(text);
        } else {
          const rawBinaryNames = String(
            this.getNodeParameter('binaryPropertyNames', itemIndex, 'data') ?? '',
          );
          const propertyNames = rawBinaryNames
            .split(',')
            .map((name) => name.trim())
            .filter(Boolean);

          if (propertyNames.length === 0) {
            throw new NodeOperationError(
              this.getNode(),
              '"Binary Property Name" is empty. Enter the name of the binary property that holds the file.',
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
                `Binary property "${propertyName}" was not found on item ${itemIndex}. The item has ${Object.keys(itemBinary ?? {}).join(', ') || 'no binary data'}.`,
                { itemIndex },
              );
            }
            const buffer = await this.helpers.getBinaryDataBuffer(itemIndex, propertyName);
            const resolvedFileName = fileNameWithType(binaryMeta, propertyName, toolSlug);
            files.push({
              buffer,
              fileName: resolvedFileName,
              mimeType: binaryMeta.mimeType || 'application/octet-stream',
            });
          }
          checkFileCount(operation, files);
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

        if (isTextPreviewable(result.contentType)) {
          if (result.buffer.byteLength <= MAX_TEXT_PREVIEW_BYTES) {
            json.textPreview = result.buffer.toString('utf8');
          } else {
            // Say so, or a workflow that reads textPreview would treat a long result as empty.
            json.textPreviewOmitted = true;
          }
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
            if (err.hint) errorJson.hint = err.hint;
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
            description: err.hint,
            httpCode: String(err.status),
          });
        }
        throw new NodeOperationError(this.getNode(), err as Error, {
          itemIndex,
          description: err instanceof BoringKitApiError ? err.hint : undefined,
        });
      }
    }

    return [returnData];
  }
}
