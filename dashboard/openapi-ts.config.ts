import { defineConfig } from '@hey-api/openapi-ts';

// Reads the OpenAPI files of the pinned contracts release (contracts.version), extracted into .contracts/ by `make generate-api`.
// Output goes to src/app/api/<name>/ and is committed; it is never edited by hand (a contract change is a regeneration).
const input = (name: string) => `.contracts/contracts/openapi/${name}.yaml`;
const output = (name: string) => `src/app/api/${name}`;

export default defineConfig(
  ['market-data', 'auth', 'ledger', 'stream', 'admin-replay'].map((name) => ({
    input: input(name),
    output: output(name),
    plugins: ['@hey-api/client-angular', '@hey-api/typescript', '@hey-api/sdk'],
  })),
);
