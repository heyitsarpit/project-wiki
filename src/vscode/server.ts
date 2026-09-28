import { inject } from "langium";
import { NodeFileSystem } from "langium/node";
import {
  createDefaultModule,
  createDefaultSharedModule,
  startLanguageServer,
} from "langium/lsp";
import { createConnection, ProposedFeatures } from "vscode-languageserver/node";

import {
  CodeSpecGeneratedModule,
  CodeSpecGeneratedSharedModule,
} from "../language/generated/module.js";
import { CodeSpecLSPModule } from "./lsp-module.js";

const connection = createConnection(ProposedFeatures.all);
const shared = inject(
  createDefaultSharedModule({
    connection,
    fileSystemProvider: NodeFileSystem.fileSystemProvider,
  }),
  CodeSpecGeneratedSharedModule,
);
const codeSpec = inject(
  createDefaultModule({ shared }),
  CodeSpecGeneratedModule,
  CodeSpecLSPModule,
);
shared.ServiceRegistry.register(codeSpec);

startLanguageServer(shared);
