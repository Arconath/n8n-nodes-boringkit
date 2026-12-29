import type { INodeProperties } from 'n8n-workflow';
import { FieldError, requireValue } from './values';

const SINGLE_FILE = [
  'compress-pdf',
  'pdf-to-text',
  'pdf-to-images',
  'split-pdf',
  'watermark-pdf',
  'xlsx-to-csv',
  'compress-image',
];
/** These tools read text; every other named operation needs files. */
const TEXT_OR_FILE = ['csv-cleaner', 'csv-to-xlsx', 'custom'];
const PAIRS: Record<string, string> = {
  'pdf-visual-compare': 'the PDF before the change and the PDF after it',
  'csv-reconcile': 'the left CSV and the right CSV',
  'pdf-form-mail-merge': 'one PDF form and one CSV file',
};

const BINARY_NAME = {
  displayName: 'Binary Property Name',
  name: 'binaryPropertyNames',
  type: 'string',
  required: true,
  default: 'data',
} satisfies INodeProperties;

const BINARY_NAMES = {
  ...BINARY_NAME,
  displayName: 'Binary Property Names',
  default: '',
  placeholder: 'e.g. file1,file2',
} satisfies INodeProperties;

export const inputProperties: INodeProperties[] = [
  {
    displayName: 'Input Mode',
    name: 'inputMode',
    type: 'options',
    required: true,
    default: 'binary',
    description: 'Whether to read a file from the item or text from a field',
    displayOptions: { show: { operation: TEXT_OR_FILE } },
    options: [
      { name: 'Binary File', value: 'binary', description: 'Read a file from the item binary data' },
      { name: 'Text', value: 'text', description: 'Use text, CSV or JSON from a field' },
    ],
  },
  {
    displayName: 'Input Mode',
    name: 'inputMode',
    type: 'options',
    required: true,
    default: 'fields',
    description: 'How to provide the invoice',
    displayOptions: { show: { operation: ['invoice-generator'] } },
    options: [
      { name: 'Fields', value: 'fields', description: 'Fill in the invoice field by field' },
      {
        name: 'JSON File',
        value: 'binary',
        description: 'Read the invoice as a JSON file from the item binary data',
      },
      {
        name: 'JSON Text',
        value: 'text',
        description: 'Use invoice JSON, for example when the number of line items varies',
      },
    ],
  },
  {
    ...BINARY_NAME,
    description: 'Name of the binary property on the item that holds the file',
    displayOptions: { show: { operation: SINGLE_FILE } },
  },
  {
    ...BINARY_NAME,
    description:
      'Name of the binary property that holds the file. Tools that take several files accept a list separated by commas.',
    displayOptions: {
      show: { operation: [...TEXT_OR_FILE, 'invoice-generator'], inputMode: ['binary'] },
    },
  },
  {
    ...BINARY_NAMES,
    description:
      'Binary properties to merge, in order and separated by commas. All files must be on the same item. For every file on the item, use the expression {{ Object.keys($binary).join(",") }}.',
    displayOptions: { show: { operation: ['merge-pdf'] } },
  },
  ...Object.entries(PAIRS).map(
    ([operation, files]): INodeProperties => ({
      ...BINARY_NAMES,
      description: `Two binary properties separated by a comma: ${files}. Both files must be on the same item.`,
      displayOptions: { show: { operation: [operation] } },
    }),
  ),
  {
    displayName: 'Text Input',
    name: 'textInput',
    type: 'string',
    required: true,
    typeOptions: { rows: 6 },
    default: '',
    description: 'Text, CSV or JSON to process',
    displayOptions: { show: { operation: TEXT_OR_FILE, inputMode: ['text'] } },
  },
  {
    displayName: 'Invoice JSON',
    name: 'textInput',
    type: 'string',
    required: true,
    typeOptions: { rows: 6 },
    default: '',
    description:
      'Invoice as a JSON object. The <a href="https://github.com/Arconath/n8n-nodes-boringkit/tree/main/templates">invoice example workflow</a> shows every field.',
    displayOptions: { show: { operation: ['invoice-generator'], inputMode: ['text'] } },
  },
];

/** The input mode in effect: a hidden Input Mode may still hold an old choice. */
export function effectiveInputMode(operation: string, chosen: unknown): 'binary' | 'fields' | 'text' {
  if (operation === 'invoice-generator') {
    return chosen === 'binary' || chosen === 'text' ? chosen : 'fields';
  }
  return TEXT_OR_FILE.includes(operation) && chosen === 'text' ? 'text' : 'binary';
}

/** Text to send. An expression that finds nothing must not become the word "undefined". */
export function readTextInput(value: unknown, label: string): string {
  const present = requireValue(value, label);
  const text = typeof present === 'object' ? JSON.stringify(present) : String(present);
  if (!text.trim()) throw new FieldError(`"${label}" is empty.`);
  return text;
}

/** Stops a run that could only return an unchanged or failed result, before it uses a cloud file. */
export function checkFileCount(
  operation: string,
  files: Array<{ fileName: string; mimeType?: string }>,
): void {
  const pair = PAIRS[operation];
  if (pair && files.length !== 2) {
    throw new FieldError(
      `This operation needs exactly two files on the same item: ${pair}. This item provides ${files.length}.`,
    );
  }
  if (SINGLE_FILE.includes(operation) && files.length !== 1) {
    throw new FieldError(`This operation takes one file per item. This item provides ${files.length}.`);
  }
  const archive = files.some((file) => /\.zip$/i.test(file.fileName) || file.mimeType === 'application/zip');
  if (operation === 'merge-pdf' && files.length < 2 && !archive) {
    throw new FieldError(
      'Merging needs at least two PDF files on the same item. If each PDF is on its own item, combine the items first, for example with the Aggregate node.',
    );
  }
}
