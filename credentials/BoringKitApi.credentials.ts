import type {
  IAuthenticateGeneric,
  ICredentialTestRequest,
  ICredentialType,
  Icon,
  INodeProperties,
} from 'n8n-workflow';

export class BoringKitApi implements ICredentialType {
  name = 'boringKitApi';
  displayName = 'BoringKit API';
  icon: Icon = {
    light: 'file:../nodes/BoringKit/boringkit.svg',
    dark: 'file:../nodes/BoringKit/boringkit.dark.svg',
  };
  documentationUrl = 'https://boringkit.com/api/docs/quickstart';

  properties: INodeProperties[] = [
    {
      displayName: 'API Key',
      name: 'apiKey',
      type: 'string',
      typeOptions: {
        password: true,
      },
      default: '',
      required: true,
      description: 'BoringKit API key with jobs:write and jobs:read scopes. Included in the 14 day trial with 40 cloud files, and in Pro with 3,000 per month.',
    },
    {
      displayName: 'Base URL',
      name: 'baseUrl',
      type: 'string',
      default: 'https://api.arconath.com/boringkit/v1',
      required: true,
      description: 'Base URL of the BoringKit API (without a trailing slash).',
    },
  ];

  authenticate: IAuthenticateGeneric = {
    type: 'generic',
    properties: {
      headers: {
        Authorization: '=Bearer {{$credentials.apiKey}}',
      },
    },
  };

  test: ICredentialTestRequest = {
    request: {
      baseURL: '={{$credentials.baseUrl}}',
      url: '/api/tools',
      method: 'GET',
    },
  };
}
