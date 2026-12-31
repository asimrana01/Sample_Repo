import { gzipSync } from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync } from 'node:fs';

const nodeImage = 'node:22-alpine';
const pgImage = 'postgres:16-alpine';
const scope = 'rt-' + randomUUID();
const modules = scope + '-modules';
const workspace = process.cwd();
const choice = process.env.FIXTURE || 'suite';
if (!['suite','users','stable','broken'].includes(choice)) throw Error('Unexpected test selection');

function run(command, args, timeout = 120000) {
  const child = spawnSync(command, args, { encoding: 'utf8', timeout, windowsHide: true });
  if (child.error) throw child.error;
  return { code: child.status, output: (child.stdout + child.stderr).trim() };
}
function docker(...args) {
  const result = run('docker', args);
  if (result.code !== 0) throw Error(result.output.slice(-1200));
  return result.output;
}

const tracked = run('git', ['ls-files', '-z', '--', '*.test.js']);
if (tracked.code !== 0) throw Error('Unable to discover test files');
const files = tracked.output.split('\0').filter(file =>
  file && (choice === 'suite' ? file !== 'test/broken.test.js' : file === 'test/' + choice + '.test.js')
);
if (!files.length) throw Error('No matching tests');
for (const file of files) {
  if (!/^[\w./-]+\.test\.js$/.test(file) || file.includes('..')) throw Error('Unexpected test path');
}

const base = ['--rm', '--memory=512m', '--cpus=1', '--pids-limit=256',
  '--cap-drop=ALL', '--security-opt=no-new-privileges', '--tmpfs', '/tmp',
  '-e', 'HOME=/tmp', '-w', '/workspace', '-v', workspace + ':/workspace:ro'];
const dbUrl = 'postgresql://postgres:test@db:5432/postgres';
function attempt(file, number) {
  const name = 'rt-' + randomUUID();
  const pg = name + '-db';
  const test = name + '-test';
  docker('network','create','--internal',name);
  try {
    docker('run','-d','--name',pg,'--network',name,'--network-alias','db',
      '--memory=512m','--tmpfs','/var/lib/postgresql/data','-e','POSTGRES_PASSWORD=test',pgImage);
    docker('exec',pg,'sh','-ec',
      'for i in $(seq 1 35); do pg_isready -h 127.0.0.1 -U postgres -q && exit 0; sleep 1; done; exit 1');
    const start = Date.now();
    const {code,output} = run('docker',['run',...base,'--name',test,'--network',name,
      '-v',modules+':/workspace/node_modules:ro','-e','NODE_ENV=test','-e','DATABASE_URL='+dbUrl,
      nodeImage,'node','--test','--test-reporter=tap','--',file]);
    const durationMs = Date.now()-start;
    if (![0,1].includes(code) || !/^# tests [1-9]\d*/m.test(output)) {
      throw Error('Test runner failed to return TAP results: '+output.slice(-700));
    }
    console.log(file+' '+(number?'retry '+number:'initial')+' '+(code?'FAIL':'PASS')+' '+durationMs+'ms');
    console.log(output.split('\n').map(line=>'  | '+line).join('\n'));
    return {number,passed:code===0,durationMs,log:output.slice(-2500)};
  } finally {
    run('docker',['rm','-f','-v',test,pg]);
    run('docker',['network','rm',name]);
  }
}

function publish(testFile, attempts, firstPass = false) {
  const passed = attempts.filter(a=>a.passed).length;
  const verdict = firstPass ? 'Passed first try' : passed===5 ? 'Not reproduced' : passed===0 ? 'Consistent failure' : 'Flaky';
  console.log(testFile+' — '+verdict+' ('+passed+'/'+attempts.length+' passed)');
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, '### '+testFile+' — '+verdict+'\n\n'+
      attempts.map(a=>'- Attempt '+a.number+': '+(a.passed?'passed':'failed')+' · '+a.durationMs+' ms').join('\n')+'\n\n');
  }
  // Check annotations are capped at 4096 characters. Group and number parts
  // so the dashboard can reassemble them even if GitHub changes their order.
  const payload = gzipSync(JSON.stringify({testFile,attempts,firstPass})).toString('base64');
  const chunks = payload.match(/.{1,3500}/g);
  const id = randomUUID();
  chunks.forEach((part,i) => {
    const header = ['REPROTRACE_V2',id,i+1,chunks.length].join(' ');
    console.log('::notice title=RepoTrace test results::'+header+' '+part);
  });
}

// Docker needs the mount point to exist before the parent becomes read-only.
mkdirSync('node_modules',{recursive:true});
docker('volume','create',modules);
try {
  // Install once into the volume. Tests only get a read-only mount and an internal network.
  docker('run',...base,'--name',scope,'-v',modules+':/workspace/node_modules',
    nodeImage,'npm',existsSync('package-lock.json')?'ci':'install','--ignore-scripts',
    '--no-audit','--no-fund',...(existsSync('package-lock.json')?[]:['--package-lock=false']));
  if (run('docker',['image','inspect',pgImage]).code !== 0) docker('pull',pgImage);
  for (const file of files) {
    const initial = attempt(file,0);
    if (initial.passed) {
      publish(file, [{ ...initial, number: 1 }], true);
      continue;
    }
    process.exitCode = 1;
    const attempts = [];
    for (let n=1;n<=5;n++) attempts.push(attempt(file,n));
    publish(file,attempts);
  }
} finally {
  run('docker',['rm','-f',scope]);
  run('docker',['volume','rm',modules]);
}
