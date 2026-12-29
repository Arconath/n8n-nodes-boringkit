import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const pkgRoot = fileURLToPath(new URL('../', import.meta.url));
const {
  BoringKit,
  BoringKitApi,
  runBoringKitTool,
} = require('../dist/index.js');
const { NodeApiError, NodeOperationError } = require('n8n-workflow');

const TEST_API_KEY = 'test-key-1';

const EXPECTED_OPERATIONS = [
  'merge-pdf',
  'compress-pdf',
  'split-pdf',
  'watermark-pdf',
  'pdf-form-mail-merge',
  'pdf-to-images',
  'pdf-to-text',
  'pdf-visual-compare',
  'xlsx-to-csv',
  'csv-to-xlsx',
  'csv-cleaner',
  'csv-reconcile',
  'compress-image',
  'invoice-generator',
  'custom',
];

const EXPECTED_TEMPLATES = [
  'webhook-merge-compress-pdf.json',
  'email-attachment-pdf-to-text.json',
  'csv-reconcile-daily-report.json',
  'xlsx-to-csv-clean-pipeline.json',
  'generate-invoice-pdf-and-store.json',
];

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function startMockServer(handler) {
  const server = http.createServer(async (req, res) => {
    try {
      const body = await readRequestBody(req);
      await handler(req, res, body);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'mock_error', message: String(err) } }));
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  return {
    baseUrl,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function createExecuteContext({
  baseUrl,
  apiKey = TEST_API_KEY,
  items,
  paramsByItem,
  continueOnFail = false,
  executionId = 'exec-1',
  runIndex = 0,
  nodeId = 'node-1',
}) {
  const node = {
    id: nodeId,
    name: 'BoringKit',
    type: 'n8n-nodes-boringkit.boringKit',
    typeVersion: 1,
  };

  return {
    getExecutionId: () => executionId,
    getInstanceId: () => 'instance-1',
    getWorkflow: () => ({ id: 'workflow-1' }),
    getWorkflowDataProxy: () => ({ $runIndex: runIndex }),
    getInputData() {
      return items;
    },
    getNodeParameter(name, itemIndex, fallbackValue) {
      const params = Array.isArray(paramsByItem) ? paramsByItem[itemIndex] : paramsByItem;
      if (params && Object.prototype.hasOwnProperty.call(params, name)) {
        return params[name];
      }
      return fallbackValue;
    },
    async getCredentials(type) {
      assert.equal(type, 'boringKitApi');
      return { apiKey, baseUrl };
    },
    getNode() {
      return node;
    },
    continueOnFail() {
      return continueOnFail;
    },
    helpers: {
      async getBinaryDataBuffer(itemIndex, propertyName) {
        const entry = items[itemIndex]?.binary?.[propertyName];
        assert.ok(entry, `missing binary property ${propertyName} on item ${itemIndex}`);
        return Buffer.from(entry.data, 'base64');
      },
      async prepareBinaryData(binaryData, filePath, mimeType) {
        const ext = filePath ? path.extname(filePath).replace(/^\./, '') : '';
        return {
          data: binaryData.toString('base64'),
          mimeType: mimeType || 'application/octet-stream',
          fileName: filePath,
          fileExtension: ext || undefined,
          fileSize: String(binaryData.byteLength),
        };
      },
    },
  };
}

test('BoringKitApi credential metadata and BoringKit node description expose all 15 operations', () => {
  const cred = new BoringKitApi();
  assert.equal(cred.name, 'boringKitApi');
  assert.equal(cred.displayName, 'BoringKit API');
  assert.equal(cred.documentationUrl, 'https://boringkit.com/api/docs/quickstart');
  assert.equal(cred.authenticate?.properties?.headers?.Authorization, '=Bearer {{$credentials.apiKey}}');
  assert.equal(cred.test?.request?.url, '/api/tools');
  assert.equal(cred.test?.request?.method, 'GET');
  assert.equal(cred.test?.request?.baseURL, '={{$credentials.baseUrl}}');

  const apiKeyProp = cred.properties.find((prop) => prop.name === 'apiKey');
  const baseUrlProp = cred.properties.find((prop) => prop.name === 'baseUrl');
  assert.ok(apiKeyProp?.required);
  assert.equal(apiKeyProp?.typeOptions?.password, true);
  assert.equal(baseUrlProp?.default, 'https://api.arconath.com/boringkit/v1');

  const node = new BoringKit();
  assert.equal(node.description.name, 'boringKit');
  assert.equal(node.description.displayName, 'BoringKit');
  assert.equal(node.description.version, 1);
  assert.deepEqual(node.description.credentials, [{ name: 'boringKitApi', required: true }]);

  const operationProps = node.description.properties.filter((prop) => prop.name === 'operation');
  const actualOperations = operationProps.flatMap((prop) => prop.options.map((opt) => opt.value));
  const resources = node.description.properties.find((prop) => prop.name === 'resource').options;
  assert.deepEqual(
    operationProps.flatMap((prop) => prop.displayOptions.show.resource).sort(),
    resources.map((opt) => opt.value).sort(),
  );
  assert.deepEqual([...actualOperations].sort(), [...EXPECTED_OPERATIONS].sort());

  const iconPath = path.join(pkgRoot, 'dist/nodes/BoringKit/boringkit.svg');
  assert.ok(fs.existsSync(iconPath), 'compiled dist icon boringkit.svg must exist');
});

test('1-call 200 OK binary PDF execution (compress-pdf) via BoringKit.execute()', async () => {
  const inputPdf = Buffer.from('%PDF-1.4\n1 0 obj <<>> endobj\n%%EOF\n', 'utf8');
  const outputPdf = Buffer.from('%PDF-1.4\n%compressed\n%%EOF\n', 'utf8');
  let capturedRequest = null;

  const mock = await startMockServer(async (req, res, body) => {
    const form = await new Request(`http://127.0.0.1${req.url}`, {
      method: req.method,
      headers: req.headers,
      body,
    }).formData();

    const files = form.getAll('file');
    const fileBuffers = [];
    for (const f of files) {
      fileBuffers.push({
        name: f.name,
        type: f.type,
        bytes: Buffer.from(await f.arrayBuffer()),
      });
    }

    capturedRequest = {
      method: req.method,
      url: req.url,
      authorization: req.headers.authorization,
      idempotencyKey: req.headers['idempotency-key'],
      files: fileBuffers,
      options: form.get('options'),
    };

    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'X-BoringKit-Output-Filename': 'report-compressed.pdf',
      'X-BoringKit-Job-Id': 'job_compress_1',
      'X-BoringKit-Cost-Units': '2',
    });
    res.end(outputPdf);
  });

  try {
    const node = new BoringKit();
    const ctx = createExecuteContext({
      baseUrl: mock.baseUrl,
      items: [
        {
          json: {},
          binary: {
            data: {
              data: inputPdf.toString('base64'),
              mimeType: 'application/pdf',
              fileName: 'report.pdf',
            },
          },
        },
      ],
      paramsByItem: {
        operation: 'compress-pdf',
        inputMode: 'binary',
        binaryPropertyNames: 'data',
        optionsJson: '{"level":"balanced"}',
        outputBinaryPropertyName: 'compressed',
        idempotencyKey: 'idem-compress-1',
      },
    });

    const [outputItems] = await node.execute.call(ctx);
    assert.equal(outputItems.length, 1);

    assert.equal(capturedRequest.method, 'POST');
    assert.equal(capturedRequest.url, '/api/run/compress-pdf');
    assert.equal(capturedRequest.authorization, `Bearer ${TEST_API_KEY}`);
    assert.equal(capturedRequest.idempotencyKey, 'idem-compress-1');
    assert.equal(capturedRequest.files.length, 1);
    assert.equal(capturedRequest.files[0].name, 'report.pdf');
    assert.equal(capturedRequest.files[0].type, 'application/pdf');
    assert.deepEqual(capturedRequest.files[0].bytes, inputPdf);
    assert.deepEqual(JSON.parse(capturedRequest.options), { level: 'balanced' });

    const item = outputItems[0];
    assert.equal(item.json.toolSlug, 'compress-pdf');
    assert.equal(item.json.jobId, 'job_compress_1');
    assert.equal(item.json.costUnits, 2);
    assert.equal(item.json.filename, 'report-compressed.pdf');
    assert.equal(item.json.contentType, 'application/pdf');
    assert.equal(item.json.byteLength, outputPdf.byteLength);
    assert.equal(item.json.textPreview, undefined);

    assert.ok(item.binary?.compressed);
    assert.equal(item.binary.compressed.fileName, 'report-compressed.pdf');
    assert.equal(item.binary.compressed.mimeType, 'application/pdf');
    assert.deepEqual(Buffer.from(item.binary.compressed.data, 'base64'), outputPdf);
  } finally {
    await mock.close();
  }
});

test('1-call 200 OK multi-file upload (merge-pdf) sends 2 multipart file parts', async () => {
  const pdf1 = Buffer.from('%PDF-1.4\n%part-one\n%%EOF\n', 'utf8');
  const pdf2 = Buffer.from('%PDF-1.4\n%part-two\n%%EOF\n', 'utf8');
  const mergedPdf = Buffer.from('%PDF-1.4\n%merged\n%%EOF\n', 'utf8');
  let receivedFiles = [];

  const mock = await startMockServer(async (req, res, body) => {
    assert.equal(req.method, 'POST');
    assert.equal(req.url, '/api/run/merge-pdf');
    const form = await new Request(`http://127.0.0.1${req.url}`, {
      method: req.method,
      headers: req.headers,
      body,
    }).formData();

    receivedFiles = [];
    for (const f of form.getAll('file')) {
      receivedFiles.push({
        name: f.name,
        type: f.type,
        bytes: Buffer.from(await f.arrayBuffer()),
      });
    }

    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Disposition': 'attachment; filename="merged-pack.pdf"',
      'X-BoringKit-Job-Id': 'job_merge_1',
      'X-BoringKit-Cost-Units': '1',
    });
    res.end(mergedPdf);
  });

  try {
    const node = new BoringKit();
    const ctx = createExecuteContext({
      baseUrl: mock.baseUrl,
      items: [
        {
          json: {},
          binary: {
            pdf1: {
              data: pdf1.toString('base64'),
              mimeType: 'application/pdf',
              fileName: 'cover.pdf',
            },
            pdf2: {
              data: pdf2.toString('base64'),
              mimeType: 'application/pdf',
              fileName: 'appendix.pdf',
            },
          },
        },
      ],
      paramsByItem: {
        operation: 'merge-pdf',
        inputMode: 'binary',
        binaryPropertyNames: 'pdf1, pdf2',
        optionsJson: '{}',
        outputBinaryPropertyName: 'data',
      },
    });

    const [outputItems] = await node.execute.call(ctx);
    assert.equal(receivedFiles.length, 2);
    assert.equal(receivedFiles[0].name, 'cover.pdf');
    assert.deepEqual(receivedFiles[0].bytes, pdf1);
    assert.equal(receivedFiles[1].name, 'appendix.pdf');
    assert.deepEqual(receivedFiles[1].bytes, pdf2);

    assert.equal(outputItems[0].json.filename, 'merged-pack.pdf');
    assert.deepEqual(Buffer.from(outputItems[0].binary.data.data, 'base64'), mergedPdf);
  } finally {
    await mock.close();
  }
});

test('1-call 200 OK text JSON execution (csv-cleaner and custom csv-to-json)', async () => {
  const seenRequests = [];

  const mock = await startMockServer(async (req, res, body) => {
    const parsed = JSON.parse(body.toString('utf8'));
    seenRequests.push({
      url: req.url,
      contentType: req.headers['content-type'],
      authorization: req.headers.authorization,
      body: parsed,
    });

    if (req.url === '/api/run/csv-cleaner') {
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'X-BoringKit-Output-Filename': 'cleaned.csv',
        'X-BoringKit-Job-Id': 'job_csv_1',
        'X-BoringKit-Cost-Units': '1',
      });
      res.end('name,amount\nAlice,42\n');
      return;
    }

    if (req.url === '/api/run/csv-to-json') {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'X-BoringKit-Output-Filename': 'rows.json',
        'X-BoringKit-Job-Id': 'job_json_1',
        'X-BoringKit-Cost-Units': '1',
      });
      res.end(JSON.stringify([{ name: 'Alice', amount: 42 }]));
      return;
    }

    res.writeHead(404);
    res.end();
  });

  try {
    const node = new BoringKit();
    const ctx = createExecuteContext({
      baseUrl: mock.baseUrl,
      items: [{ json: { id: 1 } }, { json: { id: 2 } }],
      paramsByItem: [
        {
          operation: 'csv-cleaner',
          inputMode: 'text',
          textInput: ' name , amount \n Alice , 42 \n\n',
          optionsJson: '{"trim":true}',
          outputBinaryPropertyName: 'data',
        },
        {
          operation: 'custom',
          customToolSlug: 'csv-to-json',
          inputMode: 'text',
          textInput: 'name,amount\nAlice,42\n',
          optionsJson: '{}',
          outputBinaryPropertyName: 'data',
        },
      ],
    });

    const [outputItems] = await node.execute.call(ctx);
    assert.equal(outputItems.length, 2);

    assert.equal(seenRequests[0].url, '/api/run/csv-cleaner');
    assert.equal(seenRequests[0].contentType, 'application/json');
    assert.equal(seenRequests[0].authorization, `Bearer ${TEST_API_KEY}`);
    assert.deepEqual(seenRequests[0].body, {
      text: ' name , amount \n Alice , 42 \n\n',
      options: { trim: true },
    });
    assert.equal(outputItems[0].json.toolSlug, 'csv-cleaner');
    assert.equal(outputItems[0].json.textPreview, 'name,amount\nAlice,42\n');

    assert.equal(seenRequests[1].url, '/api/run/csv-to-json');
    assert.equal(outputItems[1].json.toolSlug, 'csv-to-json');
    assert.deepEqual(JSON.parse(outputItems[1].json.textPreview), [{ name: 'Alice', amount: 42 }]);
  } finally {
    await mock.close();
  }
});

test('202 Accepted fallback polls job, requests download-intent, and omits Authorization on presigned storage download', async () => {
  const outputZip = Buffer.from('PK\x03\x04mock-zip-bytes', 'binary');
  let storageAuthHeader = 'UNSET';
  let storageDownloaded = false;
  let pollCount = 0;

  const storageServer = await startMockServer(async (req, res) => {
    storageDownloaded = true;
    storageAuthHeader = req.headers.authorization;
    res.writeHead(200, {
      'Content-Type': 'application/zip',
      'Content-Disposition': 'attachment; filename="pages.zip"',
    });
    res.end(outputZip);
  });

  const apiServer = await startMockServer(async (req, res) => {
    assert.equal(req.headers.authorization, `Bearer ${TEST_API_KEY}`);

    if (req.method === 'POST' && req.url === '/api/run/pdf-to-images') {
      res.writeHead(202, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: { id: 'job_async_99', status: 'queued' },
          meta: {
            pollUrl: '/api/jobs/job_async_99',
            downloadIntentUrl: '/api/jobs/job_async_99/download-intent',
          },
        }),
      );
      return;
    }

    if (req.method === 'GET' && req.url === '/api/jobs/job_async_99') {
      pollCount += 1;
      const status = pollCount === 1 ? 'running' : 'succeeded';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: {
            id: 'job_async_99',
            status,
            costUnits: 3,
            output:
              status === 'succeeded'
                ? { artifacts: [{ name: 'pages.zip', contentType: 'application/zip' }] }
                : undefined,
          },
        }),
      );
      return;
    }

    if (req.method === 'GET' && req.url === '/api/jobs/job_async_99/download-intent') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: {
            method: 'GET',
            url: `${storageServer.baseUrl}/presigned/pages.zip?sig=synthetic`,
            contentType: 'application/zip',
          },
        }),
      );
      return;
    }

    res.writeHead(404);
    res.end();
  });

  try {
    const result = await runBoringKitTool({
      baseUrl: apiServer.baseUrl,
      apiKey: TEST_API_KEY,
      slug: 'pdf-to-images',
      files: [
        {
          buffer: Buffer.from('%PDF-1.4\n%%EOF\n'),
          fileName: 'deck.pdf',
          mimeType: 'application/pdf',
        },
      ],
      pollIntervalMs: 5,
      maxWaitMs: 5_000,
    });

    assert.equal(pollCount, 2);
    assert.equal(storageDownloaded, true);
    assert.equal(
      storageAuthHeader,
      undefined,
      'Authorization header must NEVER be sent to presigned storage URL',
    );
    assert.equal(result.jobId, 'job_async_99');
    assert.equal(result.costUnits, 3);
    assert.equal(result.filename, 'pages.zip');
    assert.equal(result.contentType, 'application/zip');
    assert.deepEqual(result.buffer, outputZip);
  } finally {
    await apiServer.close();
    await storageServer.close();
  }
});

test('422 job_failed error propagation and continueOnFail() behavior', async () => {
  const mock = await startMockServer(async (req, res) => {
    res.writeHead(422, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        error: {
          code: 'job_failed',
          message: 'Input PDF is corrupted and cannot be parsed.',
          details: { jobId: 'job_bad_422' },
        },
      }),
    );
  });

  try {
    const node = new BoringKit();
    const baseInput = {
      baseUrl: mock.baseUrl,
      items: [
        {
          json: {},
          binary: {
            data: {
              data: Buffer.from('not-a-pdf').toString('base64'),
              mimeType: 'application/pdf',
              fileName: 'broken.pdf',
            },
          },
        },
      ],
      paramsByItem: {
        operation: 'compress-pdf',
        inputMode: 'binary',
        binaryPropertyNames: 'data',
      },
    };

    const throwingCtx = createExecuteContext({ ...baseInput, continueOnFail: false });
    await assert.rejects(
      () => node.execute.call(throwingCtx),
      (err) => {
        assert.ok(err instanceof NodeApiError);
        assert.equal(err.context.itemIndex, 0);
        assert.equal(String(err.httpCode), '422');
        assert.match(err.message, /422/);
        assert.match(err.message, /job_failed/);
        assert.match(err.message, /Input PDF is corrupted/);
        return true;
      },
    );

    const continueCtx = createExecuteContext({ ...baseInput, continueOnFail: true });
    const [outputItems] = await node.execute.call(continueCtx);
    assert.equal(outputItems.length, 1);
    assert.equal(outputItems[0].json.status, 422);
    assert.equal(outputItems[0].json.code, 'job_failed');
    assert.equal(outputItems[0].json.jobId, 'job_bad_422');
    assert.match(String(outputItems[0].json.error), /Input PDF is corrupted/);
  } finally {
    await mock.close();
  }
});

test('all 5 templates parse as valid n8n workflow JSON referencing n8n-nodes-boringkit.boringKit without real secrets', () => {
  const templatesDir = path.join(pkgRoot, 'templates');
  const files = fs.readdirSync(templatesDir).sort();
  assert.deepEqual(files, [...EXPECTED_TEMPLATES].sort());

  const secretPattern = /(sk_live_|ghp_|gho_|AKIA[0-9A-Z]{16}|BEGIN PRIVATE KEY|bk_[A-Za-z0-9]{16,})/;

  for (const file of files) {
    const raw = fs.readFileSync(path.join(templatesDir, file), 'utf8');
    assert.equal(secretPattern.test(raw), false, `${file} must not contain secret-like strings`);

    const workflow = JSON.parse(raw);
    assert.equal(typeof workflow.name, 'string');
    assert.ok(workflow.name.length > 0, `${file} must have a workflow name`);
    assert.ok(Array.isArray(workflow.nodes) && workflow.nodes.length >= 2, `${file} must define nodes`);
    assert.equal(typeof workflow.connections, 'object');
    assert.equal(workflow.active, false);

    const bkNodes = workflow.nodes.filter((n) => n.type === 'n8n-nodes-boringkit.boringKit');
    assert.ok(
      bkNodes.length >= 1,
      `${file} must include at least one n8n-nodes-boringkit.boringKit node`,
    );

    for (const bkNode of bkNodes) {
      assert.equal(bkNode.typeVersion, 1);
      const operationProp = new BoringKit().description.properties.find((prop) => (
        prop.name === 'operation' && prop.displayOptions.show.resource.includes(bkNode.parameters.resource)
      ));
      assert.ok(
        operationProp?.options.some((opt) => opt.value === bkNode.parameters.operation),
        `${file} node "${bkNode.name}" resource matches its operation`,
      );
      assert.ok(
        EXPECTED_OPERATIONS.includes(bkNode.parameters?.operation),
        `${file} node "${bkNode.name}" has valid operation`,
      );
      assert.equal(
        bkNode.credentials?.boringKitApi?.id,
        'BORINGKIT_CREDENTIAL_ID',
        `${file} must use placeholder credential ID`,
      );
    }
  }
});

test('omitted binary fileName derives extension from sanitized fileExtension or MIME type before .bin fallback', async () => {
  const samplePdf = Buffer.from('%PDF-1.4\n%%EOF\n', 'utf8');
  const uploadedNames = [];

  const mock = await startMockServer(async (req, res, body) => {
    const form = await new Request(`http://127.0.0.1${req.url}`, {
      method: req.method,
      headers: req.headers,
      body,
    }).formData();

    for (const f of form.getAll('file')) {
      uploadedNames.push({ name: f.name, type: f.type });
    }

    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'X-BoringKit-Output-Filename': 'out.pdf',
      'X-BoringKit-Job-Id': 'job_ext_1',
      'X-BoringKit-Cost-Units': '1',
    });
    res.end(samplePdf);
  });

  try {
    const node = new BoringKit();
    const ctx = createExecuteContext({
      baseUrl: mock.baseUrl,
      items: [
        {
          json: {},
          binary: {
            data: {
              data: samplePdf.toString('base64'),
              mimeType: 'application/pdf',
            },
          },
        },
        {
          json: {},
          binary: {
            sheet: {
              data: Buffer.from('a,b\n1,2\n').toString('base64'),
              mimeType: 'application/octet-stream',
              fileExtension: '.CSV',
            },
          },
        },
        {
          json: {},
          binary: {
            mystery: {
              data: Buffer.from([0x00, 0x01]).toString('base64'),
              mimeType: 'application/x-unknown',
              fileExtension: '../evil',
            },
          },
        },
      ],
      paramsByItem: [
        { operation: 'compress-pdf', inputMode: 'binary', binaryPropertyNames: 'data' },
        { operation: 'csv-cleaner', inputMode: 'binary', binaryPropertyNames: 'sheet' },
        { operation: 'compress-pdf', inputMode: 'binary', binaryPropertyNames: 'mystery' },
      ],
    });

    await node.execute.call(ctx);
    assert.deepEqual(
      uploadedNames.map((entry) => entry.name),
      ['data.pdf', 'sheet.csv', 'mystery.bin'],
    );
    assert.equal(uploadedNames[0].type, 'application/pdf');
  } finally {
    await mock.close();
  }
});

test('all 5 templates validate strictly against the public tool option schemas and invoice-generator schema', () => {
  const contractPath = path.join(pkgRoot, 'test/tool-options.json');
  const contract = JSON.parse(fs.readFileSync(contractPath, 'utf8'));
  const templatesDir = path.join(pkgRoot, 'templates');
  const autoFilledRoleOptions = new Set(['leftFile', 'rightFile', 'beforeFile', 'afterFile']);
  const invoiceFields = [
    'number',
    'issueDate',
    'dueDate',
    'currency',
    'sellerName',
    'sellerDetails',
    'logo',
    'buyerName',
    'buyerDetails',
    'taxLabel',
    'taxRate',
    'discountType',
    'discount',
    'shipping',
    'amountPaid',
    'paymentMethod',
    'notes',
    'terms',
    'accent',
  ];

  let invoiceNodesValidated = 0;

  for (const file of EXPECTED_TEMPLATES) {
    const workflow = JSON.parse(fs.readFileSync(path.join(templatesDir, file), 'utf8'));
    const bkNodes = workflow.nodes.filter((n) => n.type === 'n8n-nodes-boringkit.boringKit');

    for (const bkNode of bkNodes) {
      const params = bkNode.parameters ?? {};
      const slug = params.operation === 'custom' ? params.customToolSlug : params.operation;
      assert.ok(
        Object.prototype.hasOwnProperty.call(contract.tools, slug),
        `${file} node "${bkNode.name}": tool slug "${slug}" must exist in tool-options.json`,
      );
      assert.ok(
        Object.prototype.hasOwnProperty.call(contract.optionSchemas, slug),
        `${file} node "${bkNode.name}": optionSchemas["${slug}"] must exist in tool-options.json`,
      );

      const optionSchema = contract.optionSchemas[slug];
      const parsedOptions =
        typeof params.optionsJson === 'string' && params.optionsJson.trim()
          ? JSON.parse(params.optionsJson)
          : {};
      assert.ok(
        parsedOptions && typeof parsedOptions === 'object' && !Array.isArray(parsedOptions),
        `${file} node "${bkNode.name}": optionsJson must parse to a plain object`,
      );

      for (const [key, value] of Object.entries(parsedOptions)) {
        assert.ok(
          Object.prototype.hasOwnProperty.call(optionSchema, key),
          `${file} node "${bkNode.name}": option "${key}" is not allowed by optionSchemas["${slug}"]`,
        );
        const fieldSchema = optionSchema[key];
        assert.equal(
          typeof value,
          fieldSchema.type,
          `${file} node "${bkNode.name}": option "${key}" must have type ${fieldSchema.type}`,
        );
        if (Array.isArray(fieldSchema.enum)) {
          assert.ok(
            fieldSchema.enum.includes(value),
            `${file} node "${bkNode.name}": option "${key}" value ${JSON.stringify(value)} not in enum ${JSON.stringify(fieldSchema.enum)}`,
          );
        }
        if (typeof fieldSchema.pattern === 'string') {
          assert.match(
            String(value),
            new RegExp(fieldSchema.pattern),
            `${file} node "${bkNode.name}": option "${key}" must match ${fieldSchema.pattern}`,
          );
        }
        if (fieldSchema.type === 'number') {
          if (fieldSchema.integerRequired) {
            assert.ok(Number.isInteger(value), `${file} node "${bkNode.name}": option "${key}" must be an integer`);
          }
          if (typeof fieldSchema.minimum === 'number') {
            assert.ok(value >= fieldSchema.minimum, `${file} node "${bkNode.name}": option "${key}" below minimum`);
          }
          if (typeof fieldSchema.maximum === 'number') {
            assert.ok(value <= fieldSchema.maximum, `${file} node "${bkNode.name}": option "${key}" above maximum`);
          }
        }
        if (fieldSchema.type === 'string') {
          if (typeof fieldSchema.minLength === 'number') {
            assert.ok(value.length >= fieldSchema.minLength, `${file} node "${bkNode.name}": option "${key}" shorter than minLength`);
          }
          if (typeof fieldSchema.maxLength === 'number') {
            assert.ok(value.length <= fieldSchema.maxLength, `${file} node "${bkNode.name}": option "${key}" exceeds maxLength`);
          }
        }
      }

      for (const [key, fieldSchema] of Object.entries(optionSchema)) {
        if (fieldSchema.required && !autoFilledRoleOptions.has(key)) {
          assert.ok(
            Object.prototype.hasOwnProperty.call(parsedOptions, key),
            `${file} node "${bkNode.name}": missing required option "${key}" for "${slug}"`,
          );
        }
      }

      if (slug === 'invoice-generator') {
        invoiceNodesValidated += 1;
        const rawTextInput = String(params.textInput || '');
        const exprMatch = /^=\{\{([\s\S]+)\}\}$/.exec(rawTextInput.trim());
        assert.ok(exprMatch, `${file} invoice-generator textInput must be a valid n8n expression`);

        const evaluate = new Function('$json', `return (${exprMatch[1]});`);
        const samplePayloads = [
          { body: {} },
          {
            body: {
              invoiceNumber: 'INV-2042',
              currency: 'EUR',
              customerName: 'Acme Corp',
              items: [{ id: 'line-1', description: 'Consulting', quantity: 2, unitPrice: 125.5 }],
            },
          },
        ];

        for (const sample of samplePayloads) {
          const rendered = evaluate(sample);
          assert.equal(typeof rendered, 'string');
          const doc = JSON.parse(rendered);
          assert.ok(doc && typeof doc === 'object' && !Array.isArray(doc));

          const allowedKeys = new Set([...invoiceFields, 'kind', 'items']);
          for (const key of Object.keys(doc)) {
            assert.ok(allowedKeys.has(key), `Unexpected invoice field "${key}" in ${file}`);
          }
          for (const field of invoiceFields) {
            assert.equal(
              typeof doc[field],
              'string',
              `Invoice field "${field}" must be a string in ${file}`,
            );
          }
          assert.ok(
            Intl.supportedValuesOf('currency').includes(doc.currency),
            `Invoice currency "${doc.currency}" must be a supported ISO currency`,
          );
          assert.ok(
            ['amount', 'percent'].includes(doc.discountType),
            `Invoice discountType "${doc.discountType}" must be "amount" or "percent"`,
          );
          assert.match(doc.accent, /^#[a-fA-F0-9]{6}$/);
          assert.ok(doc.number.trim().length > 0, 'Invoice number must be non-empty');
          assert.ok(doc.sellerName.trim().length > 0, 'Invoice sellerName must be non-empty');
          assert.ok(doc.buyerName.trim().length > 0, 'Invoice buyerName must be non-empty');
          assert.ok(Array.isArray(doc.items) && doc.items.length >= 1, 'Invoice items must be a non-empty array');
          for (const item of doc.items) {
            assert.deepEqual(
              Object.keys(item).sort(),
              ['description', 'id', 'quantity', 'unitPrice'],
              'Invoice item must have exact keys id, description, quantity, unitPrice',
            );
            for (const itemField of ['id', 'description', 'quantity', 'unitPrice']) {
              assert.equal(typeof item[itemField], 'string', `Invoice item.${itemField} must be a string`);
            }
            assert.ok(item.description.trim().length > 0, 'Invoice item description must be non-empty');
          }
        }
      }
    }
  }

  assert.equal(invoiceNodesValidated, 1, 'Expected exactly one invoice-generator template node');
});


const PDF_URL = 'http://127.0.0.1:9';

/** In-memory API: each route takes the queued responses in order (last repeats). */
function fakeFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const route = `${init.method} ${new URL(url).pathname}`;
    calls.push({ route, init });
    const queue = routes[route];
    const next = queue.length > 1 ? queue.shift() : queue[0];
    return next(init);
  };
  return { fetchImpl, calls, count: (route) => calls.filter((call) => call.route === route).length };
}

const reply = (body, status = 200, headers = {}) => () => new Response(
  typeof body === 'string' ? body : JSON.stringify(body),
  { status, headers: { 'Content-Type': 'application/json', ...headers } },
);
const blip = () => { throw new TypeError('fetch failed'); };
const ACCEPTED = reply({ data: { id: 'job_9', status: 'queued' } }, 202);
const DONE = reply({ data: { id: 'job_9', status: 'succeeded', costUnits: 1 } });
const INTENT = reply({ data: { url: `${PDF_URL}/out` } });
const OUTPUT = reply('ok');

function runAccepted(routes, extra = {}) {
  const api = fakeFetch({
    'POST /api/run/csv-cleaner': [ACCEPTED],
    'GET /api/jobs/job_9': [DONE],
    'GET /api/jobs/job_9/download-intent': [INTENT],
    'GET /out': [OUTPUT],
    ...routes,
  });
  const waits = [];
  const promise = runBoringKitTool({
    baseUrl: PDF_URL,
    apiKey: TEST_API_KEY,
    slug: 'csv-cleaner',
    text: 'a',
    pollIntervalMs: 1,
    fetchImpl: api.fetchImpl,
    sleepImpl: async (ms) => { waits.push(ms); },
    ...extra,
  });
  return { api, waits, promise };
}

test('transient errors after 202 are retried, honouring Retry-After', async () => {
  const run = runAccepted({
    'GET /api/jobs/job_9': [reply('busy', 429, { 'Retry-After': '7' }), reply('bad', 502), blip, DONE],
    'GET /api/jobs/job_9/download-intent': [reply('down', 503), INTENT],
    'GET /out': [blip, OUTPUT],
  });
  const result = await run.promise;
  assert.equal(result.jobId, 'job_9');
  assert.equal(run.api.count('GET /api/jobs/job_9'), 4);
  assert.equal(run.waits[0], 7000);
  assert.equal(run.api.count('POST /api/run/csv-cleaner'), 1);
});

test('retries are bounded and the final error names the job', async () => {
  const run = runAccepted({ 'GET /api/jobs/job_9': [blip] });
  await assert.rejects(run.promise, (err) => {
    assert.equal(err.jobId, 'job_9');
    assert.match(err.message, /job_9.*fetch failed/);
    return true;
  });
  assert.equal(run.api.count('GET /api/jobs/job_9'), 5);

  const denied = runAccepted({ 'GET /api/jobs/job_9': [reply('nope', 403)] });
  await assert.rejects(denied.promise, /job_9/);
  assert.equal(denied.api.count('GET /api/jobs/job_9'), 1);
});

test('every request has a timeout', async () => {
  const hang = (init) => new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, 2000);
    init.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(init.signal.reason); });
  });
  const run = runAccepted({ 'POST /api/run/csv-cleaner': [hang] }, { requestTimeoutMs: 20, idempotencyKey: 'k-1' });
  await assert.rejects(run.promise, /timeout.*Idempotency-Key \(k-1\)/i);
});

test('server poll URLs are accepted with or without the base path, same origin only', async () => {
  const base = `${PDF_URL}/boringkit/v1`;
  for (const prefix of ['', '/boringkit/v1', base]) {
    const run = runAccepted({
      'POST /boringkit/v1/api/run/csv-cleaner': [reply({
        data: { id: 'job_9' },
        meta: { pollUrl: `${prefix}/api/jobs/job_9`, downloadIntentUrl: `${prefix}/api/jobs/job_9/download-intent` },
      }, 202)],
      'GET /boringkit/v1/api/jobs/job_9': [DONE],
      'GET /boringkit/v1/api/jobs/job_9/download-intent': [INTENT],
    }, { baseUrl: base });
    assert.equal((await run.promise).jobId, 'job_9', prefix);
  }
  const foreign = runAccepted({
    'POST /api/run/csv-cleaner': [reply({ data: { id: 'job_9' }, meta: { pollUrl: 'https://evil.example/api/jobs/job_9' } }, 202)],
  });
  await assert.rejects(foreign.promise, /origin must match/);
});

test('default idempotency key is stable across retries and distinct across runs, loops, items and nodes', async () => {
  const keys = [];
  const mock = await startMockServer(async (req, res) => {
    keys.push(req.headers['idempotency-key']);
    res.writeHead(200, { 'Content-Type': 'text/csv', 'X-BoringKit-Job-Id': 'job_key' });
    res.end('a\n');
  });
  const run = async (overrides = {}, params = {}) => {
    const ctx = createExecuteContext({
      baseUrl: mock.baseUrl,
      items: [{ json: {} }, { json: {} }],
      paramsByItem: { operation: 'csv-cleaner', inputMode: 'text', textInput: 'a', ...params },
      ...overrides,
    });
    keys.length = 0;
    await new BoringKit().execute.call(ctx);
    return [...keys];
  };
  try {
    const first = await run();
    assert.match(first[0], /^n8n-[0-9a-f]{64}$/);
    assert.deepEqual(await run(), first, 'Retry On Fail must reuse the key');
    const others = [
      ...first,
      ...await run({ executionId: 'exec-2' }),
      ...await run({ runIndex: 1 }),
      ...await run({ nodeId: 'node-2' }),
    ];
    assert.equal(new Set(others).size, 8);
    assert.deepEqual(await run({}, { idempotencyKey: 'mine' }), ['mine', 'mine']);
  } finally {
    await mock.close();
  }
});

test('node is usable as a tool, and templates retry safely', () => {
  assert.equal(new BoringKit().description.usableAsTool, true);
  const templatesDir = path.join(pkgRoot, 'templates');
  for (const file of fs.readdirSync(templatesDir)) {
    const { nodes } = JSON.parse(fs.readFileSync(path.join(templatesDir, file), 'utf8'));
    for (const node of nodes.filter((n) => n.type === 'n8n-nodes-boringkit.boringKit')) {
      assert.equal(node.retryOnFail, true, file);
    }
  }
});

test('package metadata and sources follow the verified community node rules', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'));
  assert.ok(pkg.author.name && pkg.author.email);
  assert.deepEqual(pkg.dependencies ?? {}, {});
  // n8n provides this module at run time.
  assert.deepEqual(pkg.peerDependencies, { 'n8n-workflow': '*' });
  const sources = ['nodes', 'credentials']
    .flatMap((dir) => fs.readdirSync(path.join(pkgRoot, dir), { recursive: true }).map((file) => path.join(dir, file)))
    .filter((file) => file.endsWith('.ts'));
  for (const file of sources) {
    const source = fs.readFileSync(path.join(pkgRoot, file), 'utf8');
    assert.doesNotMatch(source, /from 'node:(?!crypto)|\bglobalThis\b|\bsetTimeout\b/, file);
  }
});

test('copy and errors follow the node linter rules', async () => {
  const { description } = new BoringKit();
  for (const prop of description.properties.filter((p) => p.name === 'operation')) {
    const names = prop.options.map((option) => option.name);
    if (prop.displayOptions.show.resource.includes('pdf')) {
      assert.deepEqual(names, [...names].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())));
    }
  }
  for (const icon of [description.icon, new BoringKitApi().icon]) {
    for (const file of [icon.light, icon.dark]) {
      assert.ok(fs.existsSync(path.join(pkgRoot, 'nodes/BoringKit', path.basename(file.slice(5)))), file);
    }
  }
  const source = fs.readFileSync(path.join(pkgRoot, 'nodes/BoringKit/BoringKit.node.ts'), 'utf8');
  assert.doesNotMatch(source, /throw new Error\(/);
});

test('invalid node input reports the failing item', async () => {
  const node = new BoringKit();
  const ctx = createExecuteContext({
    baseUrl: 'http://127.0.0.1:9',
    items: [{ json: {} }],
    paramsByItem: [{ operation: 'compress-pdf', inputMode: 'binary', binaryPropertyNames: 'missing' }],
  });
  await assert.rejects(node.execute.call(ctx), (err) => {
    assert.ok(err instanceof NodeOperationError);
    assert.match(err.message, /"missing" was not found/);
    assert.equal(err.context.itemIndex, 0);
    return true;
  });
});
