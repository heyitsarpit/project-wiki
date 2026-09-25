import {
  createDefaultCoreModule,
  createDefaultSharedCoreModule,
  EmptyFileSystem,
  inject,
} from "langium";

import {
  CodeSpecGeneratedModule,
  CodeSpecGeneratedSharedModule,
} from "./generated/module.js";

export function createCodeSpecServices() {
  const shared = inject(
    createDefaultSharedCoreModule(EmptyFileSystem),
    CodeSpecGeneratedSharedModule,
  );
  const CodeSpec = inject(
    createDefaultCoreModule({ shared }),
    CodeSpecGeneratedModule,
  );
  shared.ServiceRegistry.register(CodeSpec);
  return CodeSpec;
}
