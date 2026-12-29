import type { IDataObject, INodeProperties } from 'n8n-workflow';
import { FieldError, toNumber, toText } from './values';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Shown when the invoice is filled in field by field. */
const SHOW_FIELDS = { show: { operation: ['invoice-generator'], inputMode: ['fields'] } };

/** Names match the invoice document of the API. */
const REQUIRED_TEXT: INodeProperties[] = [
  {
    displayName: 'Invoice Number',
    name: 'number',
    type: 'string',
    required: true,
    default: '',
    placeholder: 'e.g. INV-1001',
    displayOptions: SHOW_FIELDS,
  },
  {
    displayName: 'Issue Date',
    name: 'issueDate',
    type: 'string',
    required: true,
    default: '',
    placeholder: 'e.g. 2027-01-15',
    description: 'Date of the invoice as year, month and day',
    displayOptions: SHOW_FIELDS,
  },
  {
    displayName: 'Currency',
    name: 'currency',
    type: 'string',
    required: true,
    default: 'USD',
    placeholder: 'e.g. USD',
    description: 'Three letter ISO 4217 currency code',
    displayOptions: SHOW_FIELDS,
  },
  {
    displayName: 'Seller Name',
    name: 'sellerName',
    type: 'string',
    required: true,
    default: '',
    placeholder: 'e.g. Example Studio LLC',
    displayOptions: SHOW_FIELDS,
  },
  {
    displayName: 'Buyer Name',
    name: 'buyerName',
    type: 'string',
    required: true,
    default: '',
    placeholder: 'e.g. Sample Client Inc.',
    displayOptions: SHOW_FIELDS,
  },
];

const LINE_ITEMS: INodeProperties = {
  displayName: 'Line Items',
  name: 'lineItems',
  type: 'fixedCollection',
  required: true,
  default: {},
  typeOptions: { multipleValues: true, multipleValueButtonText: 'Add Line Item' },
  placeholder: 'Add Line Item',
  description: 'Products or services on the invoice',
  displayOptions: SHOW_FIELDS,
  options: [
    {
      displayName: 'Line Item',
      name: 'item',
      values: [
        {
          displayName: 'Description',
          name: 'description',
          type: 'string',
          required: true,
          default: '',
        },
        {
          displayName: 'Quantity',
          name: 'quantity',
          type: 'number',
          required: true,
          default: 1,
          typeOptions: { minValue: 0 },
        },
        {
          displayName: 'Unit Price',
          name: 'unitPrice',
          type: 'number',
          required: true,
          default: 0,
        },
      ],
    },
  ],
};

export const invoiceProperties: INodeProperties[] = [...REQUIRED_TEXT, LINE_ITEMS];

export const invoiceOptions: INodeProperties[] = [
  {
    displayName: 'Accent Color',
    name: 'accent',
    type: 'color',
    default: '#111111',
    description: 'Color of headings and lines, as a hex value',
  },
  {
    displayName: 'Amount Paid',
    name: 'amountPaid',
    type: 'number',
    default: 0,
    typeOptions: { minValue: 0 },
    description: 'Amount already paid, in the invoice currency',
  },
  {
    displayName: 'Buyer Details',
    name: 'buyerDetails',
    type: 'string',
    default: '',
    typeOptions: { rows: 3 },
    description: 'Address, tax number or other details below the buyer name',
  },
  {
    displayName: 'Discount',
    name: 'discount',
    type: 'number',
    default: 0,
    typeOptions: { minValue: 0 },
    description: 'Discount as an amount, or as a percentage when Discount Type is Percent',
  },
  {
    displayName: 'Discount Type',
    name: 'discountType',
    type: 'options',
    default: 'amount',
    options: [
      { name: 'Amount', value: 'amount' },
      { name: 'Percent', value: 'percent' },
    ],
  },
  {
    displayName: 'Due Date',
    name: 'dueDate',
    type: 'string',
    default: '',
    placeholder: 'e.g. 2027-01-29',
    description: 'Payment deadline as year, month and day',
  },
  {
    displayName: 'Notes',
    name: 'notes',
    type: 'string',
    default: '',
    typeOptions: { rows: 3 },
  },
  {
    displayName: 'Payment Method',
    name: 'paymentMethod',
    type: 'string',
    default: '',
    placeholder: 'e.g. Bank transfer',
  },
  {
    displayName: 'Seller Details',
    name: 'sellerDetails',
    type: 'string',
    default: '',
    typeOptions: { rows: 3 },
    description: 'Address, tax number or other details below the seller name',
  },
  {
    displayName: 'Shipping',
    name: 'shipping',
    type: 'number',
    default: 0,
    typeOptions: { minValue: 0 },
    description: 'Shipping cost, in the invoice currency',
  },
  {
    displayName: 'Tax Label',
    name: 'taxLabel',
    type: 'string',
    default: 'Tax',
    placeholder: 'e.g. VAT',
  },
  {
    displayName: 'Tax Rate (%)',
    name: 'taxRate',
    type: 'number',
    default: 0,
    typeOptions: { minValue: 0, maxValue: 100 },
  },
  {
    displayName: 'Terms',
    name: 'terms',
    type: 'string',
    default: '',
    typeOptions: { rows: 3 },
    placeholder: 'e.g. Net 14',
  },
];

/** Every field the API requires, with the value that leaves it off the invoice. */
const BLANK_INVOICE: Record<string, string> = {
  number: '',
  issueDate: '',
  dueDate: '',
  currency: '',
  sellerName: '',
  sellerDetails: '',
  logo: '',
  buyerName: '',
  buyerDetails: '',
  taxLabel: 'Tax',
  taxRate: '0',
  discountType: 'amount',
  discount: '0',
  shipping: '0',
  amountPaid: '0',
  paymentMethod: '',
  notes: '',
  terms: '',
  accent: '#111111',
};

/** Plain decimal text: the API does not read exponents such as 1e-7. */
function decimal(value: unknown, label: string): string {
  const text = String(toNumber(value, label));
  if (!/^-?\d+(\.\d+)?$/.test(text)) throw new FieldError(`"${label}" is too large or too small.`);
  return text;
}

function isoDate(value: string, label: string): string {
  if (!ISO_DATE.test(value)) throw new FieldError(`"${label}" must be a date such as 2027-01-15.`);
  return value;
}

/** Builds the invoice document from the form fields. `options` are already typed. */
export function buildInvoice(
  param: (name: string) => unknown,
  options: Record<string, unknown>,
): string {
  const invoice: Record<string, unknown> = { ...BLANK_INVOICE };
  for (const field of REQUIRED_TEXT) {
    invoice[field.name] = toText(param(field.name), field.displayName).trim();
  }
  for (const field of invoiceOptions) {
    const value = options[field.name];
    if (value === undefined) continue;
    invoice[field.name] = field.type === 'number' ? decimal(value, field.displayName) : value;
  }
  isoDate(String(invoice.issueDate), 'Issue Date');
  if (invoice.dueDate) isoDate(String(invoice.dueDate), 'Due Date');
  invoice.currency = String(invoice.currency).toUpperCase();

  const items = (param('lineItems') as IDataObject | undefined)?.item;
  if (!Array.isArray(items) || items.length === 0) {
    throw new FieldError('Add at least one entry under "Line Items".');
  }
  invoice.items = (items as IDataObject[]).map((item, index) => ({
    id: String(index + 1),
    description: toText(item.description, `Description of line item ${index + 1}`),
    quantity: decimal(item.quantity, `Quantity of line item ${index + 1}`),
    unitPrice: decimal(item.unitPrice, `Unit Price of line item ${index + 1}`),
  }));
  return JSON.stringify(invoice);
}

/** Names what is wrong with an invoice written as JSON before it uses a cloud file. */
export function checkInvoiceJson(text: string): void {
  let invoice: Record<string, unknown> | undefined;
  try {
    invoice = JSON.parse(text) as Record<string, unknown>;
  } catch {
    invoice = undefined;
  }
  if (!invoice || typeof invoice !== 'object' || Array.isArray(invoice)) {
    throw new FieldError('The invoice must be one JSON object.');
  }
  const source = invoice;
  const wrong = Object.keys(BLANK_INVOICE).filter((name) => typeof source[name] !== 'string');
  const blank = ['number', 'currency', 'sellerName', 'buyerName'].filter(
    (name) => typeof source[name] === 'string' && !String(source[name]).trim(),
  );
  if (!Array.isArray(source.items) || source.items.length === 0) blank.push('items');
  else {
    source.items.forEach((item: unknown, index) => {
      for (const name of ['id', 'description', 'quantity', 'unitPrice']) {
        const value = (item as Record<string, unknown> | null)?.[name];
        if (typeof value !== 'string') wrong.push(`items[${index}].${name}`);
        else if (!value.trim()) blank.push(`items[${index}].${name}`);
      }
    });
  }
  if (wrong.length) {
    throw new FieldError(
      `These invoice fields are missing or not text: ${wrong.join(', ')}. Use "" for a field you do not need.`,
    );
  }
  if (blank.length) throw new FieldError(`These invoice fields are empty: ${blank.join(', ')}.`);
}
