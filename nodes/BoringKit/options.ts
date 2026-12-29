import type {
  IDataObject,
  IExecuteFunctions,
  INodeProperties,
  INodePropertyOptions,
} from 'n8n-workflow';
import { invoiceOptions } from './invoice';
import { FieldError, readField, toText } from './values';

const DELIMITERS: INodePropertyOptions[] = [
  { name: 'Comma', value: ',' },
  { name: 'Pipe', value: '|' },
  { name: 'Semicolon', value: ';' },
  { name: 'Tab', value: '\t' },
];

const AUTO_DELIMITERS: INodePropertyOptions[] = [
  { name: 'Detect Automatically', value: 'auto' },
  ...DELIMITERS,
];

const OUTPUT_BINARY_PROPERTY: INodeProperties = {
  displayName: 'Output Binary Property',
  name: 'outputBinaryPropertyName',
  type: 'string',
  default: 'data',
  description: 'Name of the binary property where the BoringKit output file will be stored',
};

const IDEMPOTENCY_KEY: INodeProperties = {
  displayName: 'Idempotency Key',
  name: 'idempotencyKey',
  type: 'string',
  default: '',
  description:
    'Leave this out to use a key that stays the same across Retry On Fail attempts and differs per execution, loop run and item. A custom key must be unique per intended job.',
};

/** Optional settings of each operation, named exactly as the BoringKit API names them. */
const ADDITIONAL_OPTIONS: Record<string, INodeProperties[]> = {
  'compress-pdf': [
    {
      displayName: 'Compression Level',
      name: 'level',
      type: 'options',
      default: 'balanced',
      description: 'How strongly to compress; stronger levels lower image quality more',
      options: [
        { name: 'Balanced', value: 'balanced' },
        { name: 'Light', value: 'light' },
        { name: 'Strong', value: 'strong' },
      ],
    },
    {
      displayName: 'Grayscale',
      name: 'grayscale',
      type: 'boolean',
      default: false,
      description: 'Whether to convert the document to grayscale',
    },
    {
      displayName: 'Remove Metadata',
      name: 'stripMetadata',
      type: 'boolean',
      default: false,
      description: 'Whether to remove document metadata such as author and title',
    },
  ],
  'merge-pdf': [],
  'pdf-to-text': [],
  'split-pdf': [],
  'pdf-form-mail-merge': [
    {
      displayName: 'Font Size',
      name: 'fontSize',
      type: 'number',
      default: 12,
      typeOptions: { minValue: 8, maxValue: 18, numberPrecision: 0 },
      description: 'Font size of the filled text, from 8 to 18 points',
    },
    {
      displayName: 'Ignored Columns',
      name: 'ignoredColumns',
      type: 'string',
      default: [],
      typeOptions: { multipleValues: true, multipleValueButtonText: 'Add Column' },
      description: 'Every CSV column that no form field uses, so that no data is left out by accident',
    },
  ],
  'pdf-to-images': [
    {
      displayName: 'DPI',
      name: 'dpi',
      type: 'number',
      default: 144,
      typeOptions: { minValue: 36, maxValue: 600, numberPrecision: 0 },
      description: 'Resolution of the images, from 36 to 600',
    },
    {
      displayName: 'Image Format',
      name: 'format',
      type: 'options',
      default: 'png',
      description: 'File format of the page images',
      options: [
        { name: 'JPEG', value: 'jpeg' },
        { name: 'PNG', value: 'png' },
      ],
    },
    {
      displayName: 'JPEG Quality',
      name: 'quality',
      type: 'number',
      default: 0.9,
      typeOptions: { minValue: 0.01, maxValue: 1, numberPrecision: 2 },
      description: 'Quality of JPEG images, from 0.01 to 1',
    },
    {
      displayName: 'Pages',
      name: 'pages',
      type: 'string',
      default: 'all',
      placeholder: 'e.g. 1-3,5',
      description: 'Pages to convert, as page numbers and ranges, or all',
    },
  ],
  'pdf-visual-compare': [
    {
      displayName: 'DPI',
      name: 'dpi',
      type: 'options',
      default: '72',
      description: 'Resolution at which the pages are compared',
      options: [
        { name: '72', value: '72' },
        { name: '96', value: '96' },
      ],
    },
    {
      displayName: 'Threshold',
      name: 'threshold',
      type: 'number',
      default: 0,
      typeOptions: { minValue: 0, maxValue: 32, numberPrecision: 0 },
      description: 'Color difference to ignore, from 0 (exact) to 32',
    },
  ],
  'watermark-pdf': [
    {
      displayName: 'Bold',
      name: 'bold',
      type: 'boolean',
      default: false,
      description: 'Whether to use bold text',
    },
    {
      displayName: 'Color',
      name: 'color',
      type: 'color',
      default: '#888888',
      description: 'Text color as a hex value',
    },
    {
      displayName: 'Font Size',
      name: 'fontSize',
      type: 'number',
      default: 36,
      typeOptions: { minValue: 4, maxValue: 144, numberPrecision: 2 },
      description: 'Font size, from 4 to 144 points',
    },
    {
      displayName: 'Opacity',
      name: 'opacity',
      type: 'number',
      default: 0.25,
      typeOptions: { minValue: 0, maxValue: 1, numberPrecision: 2 },
      description: 'Opacity, from 0 (invisible) to 1 (solid)',
    },
    {
      displayName: 'Pages',
      name: 'pages',
      type: 'string',
      default: 'all',
      placeholder: 'e.g. 1-3,5',
      description: 'Pages to watermark, as page numbers and ranges, or all',
    },
    {
      displayName: 'Position',
      name: 'position',
      type: 'options',
      default: 'center',
      description: 'Where to place the watermark on each page',
      options: [
        { name: 'Bottom', value: 'bottom' },
        { name: 'Center', value: 'center' },
        { name: 'Tile', value: 'tile' },
        { name: 'Top', value: 'top' },
      ],
    },
    {
      displayName: 'Rotation',
      name: 'rotation',
      type: 'number',
      default: -45,
      typeOptions: { minValue: -360, maxValue: 360, numberPrecision: 2 },
      description: 'Rotation of the text in degrees, from -360 to 360',
    },
  ],
  'xlsx-to-csv': [
    {
      displayName: 'Add Byte Order Mark',
      name: 'bom',
      type: 'boolean',
      default: false,
      description: 'Whether to start the CSV with a UTF-8 byte order mark',
    },
    {
      displayName: 'Dates',
      name: 'dates',
      type: 'options',
      default: 'iso',
      description: 'How to write date cells',
      options: [
        { name: 'Excel Serial Number', value: 'serial' },
        { name: 'ISO 8601', value: 'iso' },
      ],
    },
    {
      displayName: 'Output Delimiter',
      name: 'delimiter',
      type: 'options',
      default: ',',
      description: 'Character that separates the output columns',
      options: DELIMITERS,
    },
    {
      displayName: 'Protect Against Formulas',
      name: 'spreadsheetSafe',
      type: 'boolean',
      default: true,
      description: 'Whether to neutralize cells that a spreadsheet app would run as formulas',
    },
    {
      displayName: 'Sheet',
      name: 'sheet',
      type: 'string',
      default: '1',
      placeholder: 'e.g. 1',
      description: 'Sheet number counted from 1, or all to export every sheet',
    },
  ],
  'csv-to-xlsx': [
    {
      displayName: 'Bold Header',
      name: 'headerBold',
      type: 'boolean',
      default: true,
      description: 'Whether to make the first row bold',
    },
    {
      displayName: 'Input Delimiter',
      name: 'delimiter',
      type: 'options',
      default: 'auto',
      description: 'Character that separates the input columns',
      options: AUTO_DELIMITERS,
    },
    {
      displayName: 'Numbers',
      name: 'numbers',
      type: 'options',
      default: 'text',
      description: 'How to store values that look like numbers',
      options: [
        { name: 'Detect Numbers', value: 'detect' },
        { name: 'Keep as Text', value: 'text' },
      ],
    },
  ],
  'csv-cleaner': [
    {
      displayName: 'Collapse Spaces',
      name: 'collapseSpaces',
      type: 'boolean',
      default: true,
      description: 'Whether to replace repeated spaces and tabs with one space',
    },
    {
      displayName: 'Duplicate Check Columns',
      name: 'dedupeColumns',
      type: 'string',
      default: [],
      typeOptions: { multipleValues: true, multipleValueButtonText: 'Add Column' },
      description:
        'Columns that decide whether two rows are duplicates, by header name, or by number counted from 1 when First Row Is Header is off. Header names must be unique. Adding a column also removes duplicate rows.',
    },
    {
      displayName: 'First Row Is Header',
      name: 'header',
      type: 'boolean',
      default: true,
      description: 'Whether the first row holds the column names',
    },
    {
      displayName: 'Ignore Case',
      name: 'ignoreCase',
      type: 'boolean',
      default: false,
      description: 'Whether to ignore upper and lower case when looking for duplicate rows',
    },
    {
      displayName: 'Input Delimiter',
      name: 'delimiter',
      type: 'options',
      default: 'auto',
      description: 'Character that separates the input columns',
      options: AUTO_DELIMITERS,
    },
    {
      displayName: 'Output Delimiter',
      name: 'outputDelimiter',
      type: 'options',
      default: 'same',
      description: 'Character that separates the output columns',
      options: [{ name: 'Same as Input', value: 'same' }, ...DELIMITERS],
    },
    {
      displayName: 'Output Format',
      name: 'format',
      type: 'options',
      default: 'csv',
      description: 'Format of the cleaned data',
      options: [
        { name: 'CSV', value: 'csv' },
        { name: 'Markdown Table', value: 'markdown' },
      ],
    },
    {
      displayName: 'Protect Against Formulas',
      name: 'spreadsheetSafe',
      type: 'boolean',
      default: false,
      description: 'Whether to neutralize cells that a spreadsheet app would run as formulas',
    },
    {
      displayName: 'Remove Duplicate Rows',
      name: 'dedupe',
      type: 'boolean',
      default: false,
      description: 'Whether to keep only the first of several equal rows',
    },
    {
      displayName: 'Remove Empty Columns',
      name: 'removeEmptyColumns',
      type: 'boolean',
      default: true,
      description: 'Whether to remove columns without any value',
    },
    {
      displayName: 'Remove Empty Rows',
      name: 'removeEmptyRows',
      type: 'boolean',
      default: true,
      description: 'Whether to remove rows without any value',
    },
    {
      displayName: 'Trim Spaces',
      name: 'trim',
      type: 'boolean',
      default: true,
      description: 'Whether to remove spaces at the start and end of each cell',
    },
  ],
  'csv-reconcile': [
    {
      displayName: 'Input Delimiter',
      name: 'delimiter',
      type: 'options',
      default: ',',
      description: 'Character that separates the columns in both files',
      options: DELIMITERS,
    },
  ],
  'compress-image': [
    {
      displayName: 'Background Color',
      name: 'background',
      type: 'color',
      default: '#ffffff',
      description: 'Color placed behind transparent areas when the output format has no transparency',
    },
    {
      displayName: 'Maximum Dimension',
      name: 'maxDimension',
      type: 'number',
      default: 2000,
      typeOptions: { minValue: 1, maxValue: 12000, numberPrecision: 0 },
      description: 'Longest side of the output in pixels, from 1 to 12000',
    },
    {
      displayName: 'Output Format',
      name: 'format',
      type: 'options',
      default: 'same',
      description: 'File format of the output image',
      options: [
        { name: 'AVIF', value: 'image/avif' },
        { name: 'JPEG', value: 'image/jpeg' },
        { name: 'PNG', value: 'image/png' },
        { name: 'Same as Input', value: 'same' },
        { name: 'WebP', value: 'image/webp' },
      ],
    },
    {
      displayName: 'Quality',
      name: 'quality',
      type: 'number',
      default: 0.8,
      typeOptions: { minValue: 0.01, maxValue: 1, numberPrecision: 2 },
      description: 'Output quality, from 0.01 to 1',
    },
    {
      displayName: 'Target Size (Bytes)',
      name: 'targetBytes',
      type: 'number',
      default: 500000,
      typeOptions: { minValue: 1, maxValue: 33554432, numberPrecision: 0 },
      description: 'File size to aim for, in bytes; very small targets may not be reachable',
    },
  ],
  custom: [],
};

/** Fields an operation cannot run without. */
const REQUIRED_OPTIONS: INodeProperties[] = [
  {
    displayName: 'Split By',
    name: 'splitMode',
    type: 'options',
    required: true,
    default: 'pages',
    description: 'How to divide the document into files',
    displayOptions: { show: { operation: ['split-pdf'] } },
    options: [
      { name: 'Custom Ranges', value: 'ranges', description: 'One file for each range' },
      { name: 'Fixed Number of Pages', value: 'every', description: 'One file for every few pages' },
      { name: 'Single Pages', value: 'pages', description: 'One file for each selected page' },
    ],
  },
  {
    displayName: 'Pages',
    name: 'splitPages',
    type: 'string',
    required: true,
    default: 'all',
    placeholder: 'e.g. 1-3,5',
    description: 'Pages to extract, as page numbers and ranges, or all',
    displayOptions: { show: { operation: ['split-pdf'], splitMode: ['pages'] } },
  },
  {
    displayName: 'Pages per File',
    name: 'splitEvery',
    type: 'number',
    required: true,
    default: 2,
    typeOptions: { minValue: 1, maxValue: 200, numberPrecision: 0 },
    description: 'Number of pages in each output file, from 1 to 200',
    displayOptions: { show: { operation: ['split-pdf'], splitMode: ['every'] } },
  },
  {
    displayName: 'Ranges',
    name: 'splitRanges',
    type: 'string',
    required: true,
    default: '',
    placeholder: 'e.g. 1-3,4-6',
    description: 'Page ranges separated by commas; each range becomes one file',
    displayOptions: { show: { operation: ['split-pdf'], splitMode: ['ranges'] } },
  },
  {
    displayName: 'Watermark Text',
    name: 'watermarkText',
    type: 'string',
    required: true,
    default: '',
    placeholder: 'e.g. DRAFT',
    description: 'Text to place on the pages',
    displayOptions: { show: { operation: ['watermark-pdf'] } },
  },
  {
    displayName: 'Key Column',
    name: 'reconcileKey',
    type: 'string',
    required: true,
    default: '',
    placeholder: 'e.g. invoice_id',
    description: 'Header of the column that identifies the same record in both files',
    displayOptions: { show: { operation: ['csv-reconcile'] } },
  },
  {
    displayName: 'Form Fields',
    name: 'formFields',
    type: 'fixedCollection',
    required: true,
    default: {},
    typeOptions: { multipleValues: true, multipleValueButtonText: 'Add Form Field' },
    placeholder: 'Add Form Field',
    description: 'The CSV column that fills each PDF form field; every form field needs one',
    displayOptions: { show: { operation: ['pdf-form-mail-merge'] } },
    options: [
      {
        displayName: 'Form Field',
        name: 'field',
        values: [
          {
            displayName: 'PDF Field Name',
            name: 'name',
            type: 'string',
            required: true,
            default: '',
            description: 'Exact name of the field in the PDF form',
          },
          {
            displayName: 'CSV Column',
            name: 'column',
            type: 'string',
            required: true,
            default: '',
            description: 'Exact header of the CSV column',
          },
        ],
      },
    ],
  },
  {
    displayName: 'Tool Options',
    name: 'toolOptions',
    type: 'fixedCollection',
    default: {},
    typeOptions: { multipleValues: true, multipleValueButtonText: 'Add Option' },
    placeholder: 'Add Option',
    description:
      'Options of the chosen tool. The <a href="https://boringkit.com/api/docs">API documentation</a> lists their names and types.',
    displayOptions: { show: { operation: ['custom'] } },
    options: [
      {
        displayName: 'Option',
        name: 'option',
        values: [
          {
            displayName: 'Name',
            name: 'name',
            type: 'string',
            required: true,
            default: '',
            placeholder: 'e.g. width',
            description: 'Name of the option in the API documentation',
          },
          {
            displayName: 'Type',
            name: 'type',
            type: 'options',
            default: 'string',
            description: 'Type of the option in the API documentation',
            options: [
              { name: 'Boolean', value: 'boolean' },
              { name: 'Number', value: 'number' },
              { name: 'Text', value: 'string' },
            ],
          },
          {
            displayName: 'Value',
            name: 'stringValue',
            type: 'string',
            default: '',
            displayOptions: { show: { type: ['string'] } },
          },
          {
            displayName: 'Value',
            name: 'numberValue',
            type: 'number',
            default: 0,
            displayOptions: { show: { type: ['number'] } },
          },
          {
            displayName: 'Value',
            name: 'booleanValue',
            type: 'boolean',
            default: false,
            description: 'Whether to turn this option on',
            displayOptions: { show: { type: ['boolean'] } },
          },
        ],
      },
    ],
  },
];

function additionalOptions(
  options: INodeProperties[],
  show: Record<string, Array<string | number | boolean>>,
): INodeProperties {
  return {
    displayName: 'Additional Options',
    name: 'additionalOptions',
    type: 'collection',
    placeholder: 'Add Option',
    default: {},
    displayOptions: { show },
    options: [...options, IDEMPOTENCY_KEY, OUTPUT_BINARY_PROPERTY].sort((a, b) =>
      a.displayName.localeCompare(b.displayName),
    ),
  };
}

export const toolOptionProperties: INodeProperties[] = [
  ...REQUIRED_OPTIONS,
  ...Object.entries(ADDITIONAL_OPTIONS).map(([operation, options]) =>
    additionalOptions(options, { operation: [operation] }),
  ),
  additionalOptions(invoiceOptions, { operation: ['invoice-generator'], inputMode: ['fields'] }),
  additionalOptions([], { operation: ['invoice-generator'], inputMode: ['binary', 'text'] }),
];

function entries(value: unknown, name: string): IDataObject[] {
  const list = (value as IDataObject | undefined)?.[name];
  return Array.isArray(list) ? (list as IDataObject[]) : [];
}

function requiredField(name: string): INodeProperties {
  return REQUIRED_OPTIONS.find((field) => field.name === name) as INodeProperties;
}

/** Columns that decide on duplicates, in the form the API takes: names, or numbers without a header. */
function duplicateColumns(columns: string[], hasHeader: boolean): string {
  if (hasHeader) return JSON.stringify(columns);
  return JSON.stringify(
    columns.map((column) => {
      if (!/^[1-9]\d*$/.test(column.trim())) {
        throw new FieldError(
          `"Duplicate Check Columns" must use column numbers counted from 1 when First Row Is Header is off, but it holds "${column}".`,
        );
      }
      return Number(column);
    }),
  );
}

/** The options the user added, converted to the type each field declares. */
export function readAdditionalOptions(
  context: IExecuteFunctions,
  operation: string,
  itemIndex: number,
): Record<string, unknown> {
  const fields = operation === 'invoice-generator' ? invoiceOptions : ADDITIONAL_OPTIONS[operation] ?? [];
  const added = context.getNodeParameter('additionalOptions', itemIndex, {}) as IDataObject;
  const options: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(added)) {
    const field = fields.find((candidate) => candidate.name === name);
    if (!field) continue;
    // An invoice may leave a text such as Notes blank; a blank tool option is a mistake.
    const blank = operation === 'invoice-generator' && field.type === 'string' && value === '';
    options[name] = blank ? '' : readField(value, field);
  }
  return options;
}

/** The options object BoringKit receives, built from the typed fields of the chosen operation. */
export function readToolOptions(
  context: IExecuteFunctions,
  operation: string,
  itemIndex: number,
): Record<string, unknown> {
  // Invoice fields belong to the document, which the API takes as input.
  if (operation === 'invoice-generator') return {};

  const required = (name: string) => {
    const field = requiredField(name);
    return readField(context.getNodeParameter(name, itemIndex, field.default), field);
  };
  const options = readAdditionalOptions(context, operation, itemIndex);

  switch (operation) {
    case 'split-pdf':
      options.mode = required('splitMode');
      if (options.mode === 'every') options.every = required('splitEvery');
      else if (options.mode === 'ranges') options.ranges = required('splitRanges');
      else options.pages = required('splitPages');
      break;
    case 'watermark-pdf':
      options.text = required('watermarkText');
      break;
    case 'csv-reconcile':
      options.key = required('reconcileKey');
      break;
    case 'csv-cleaner': {
      const columns = options.dedupeColumns as string[] | undefined;
      delete options.dedupeColumns;
      if (columns?.length) {
        options.dedupeColumns = duplicateColumns(columns, options.header !== false);
        options.dedupe = true;
      }
      break;
    }
    case 'pdf-form-mail-merge': {
      const mapping = new Map<string, string>();
      for (const field of entries(context.getNodeParameter('formFields', itemIndex, {}), 'field')) {
        const name = toText(field.name, 'PDF Field Name');
        if (mapping.has(name)) throw new FieldError(`The PDF field "${name}" is listed more than once.`);
        mapping.set(name, toText(field.column, `CSV Column for ${name}`));
      }
      if (!mapping.size) throw new FieldError('Add at least one entry under "Form Fields".');
      options.mapping = JSON.stringify(Object.fromEntries(mapping));
      if (options.ignoredColumns !== undefined) {
        options.ignoredColumns = JSON.stringify(options.ignoredColumns);
      }
      break;
    }
    case 'custom':
      for (const option of entries(context.getNodeParameter('toolOptions', itemIndex, {}), 'option')) {
        const name = toText(option.name, 'Name of a tool option').trim();
        if (Object.hasOwn(options, name)) throw new FieldError(`The option "${name}" is listed more than once.`);
        const type = String(option.type ?? 'string');
        const value = option[`${type}Value`];
        // A text option may be blank on purpose, for example to remove text.
        options[name] =
          type === 'string' && value === ''
            ? ''
            : readField(value, { displayName: name, name, type, default: '' } as INodeProperties);
      }
      break;
  }
  return options;
}
