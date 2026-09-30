import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
const variant=process.argv[2] ?? 'candidate';
const directory=resolve(process.argv[3] ?? '.');
const output=resolve('benchmarks/cli/main-effect-bundle-2026-09-30/profile');
const archive=resolve('benchmarks/cli/fixtures/workflow-cli-bun-packaging-fixture-2026-09-29.tar.gz');
const runs=[];
for(let n=1;n<=3;n++){
 const root=await mkdtemp(join(tmpdir(),'spec-targeted-profile-'));
 execFileSync('tar',['-xzf',archive,'-C',root]);
 const args=['--cpu-prof','--cpu-prof-interval=1000',`--cpu-prof-dir=${output}`,`--cpu-prof-name=${variant}-${n}.cpuprofile`,join(directory,'dist/workflow-cli/workflow-cli-bootstrap.mjs'),'repair','format','--write','specs/BenchSpec000A.spec','--json','--root',root];
 const start=performance.now();const result=spawnSync(process.execPath,args,{encoding:'utf8'});
 runs.push({command:[process.execPath,...args],wallMs:performance.now()-start,exitCode:result.status,stdout:result.stdout.replaceAll(root,'<SCRATCH>'),stderr:result.stderr.replaceAll(root,'<SCRATCH>')});
 await rm(root,{recursive:true,force:true});
 if(result.status!==0)throw new Error(result.stderr);
}
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
await writeFile(join(output,`${variant}-runs.json`),JSON.stringify({revision:execFileSync('git',['-C',directory,'rev-parse','HEAD'],{encoding:'utf8'}).trim(),worktree:directory,fixtureArchiveSha256:sha256(await readFile(archive)),viteConfigSha256:sha256(await readFile(join(directory,'vite.config.ts'))),runs},null,2)+'\n');
console.log(runs.map(({wallMs,exitCode})=>({wallMs,exitCode})));
