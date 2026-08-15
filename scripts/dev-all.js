const { spawn, spawnSync } = require('child_process');
const path = require('path');

const root = path.resolve(__dirname, '..');
const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const dockerCmd = process.platform === 'win32' ? 'docker' : 'docker';
const infraArgs = ['compose', '-f', 'infra/docker-compose.yml', 'up', '-d', 'postgres', 'mongo', 'redis', 'kafka'];

const dockerResult = spawnSync(dockerCmd, infraArgs, { cwd: root, stdio: 'inherit', shell: true });
if (dockerResult.error) {
  console.warn('[infra] Docker is unavailable or not running; continuing without starting shared services.');
} else if (dockerResult.status !== 0) {
  console.warn('[infra] Shared services did not start cleanly; continuing with the app processes.');
}

const commands = [
  { name: 'auth', cmd: npmCmd, args: ['run', 'auth'], cwd: root },
  { name: 'gateway', cmd: npmCmd, args: ['run', 'gateway'], cwd: root },
  { name: 'chat', cmd: npmCmd, args: ['run', 'chat'], cwd: root },
  { name: 'file', cmd: npmCmd, args: ['run', 'file'], cwd: root },
  { name: 'notifications', cmd: npmCmd, args: ['run', 'notifications'], cwd: root },
  { name: 'frontend', cmd: npmCmd, args: ['run', 'frontend'], cwd: root },
];

const processes = commands.map(({ name, cmd, args, cwd }) => {
  const child = spawn(cmd, args, { cwd, stdio: 'inherit', shell: true });
  child.on('exit', (code) => {
    if (code !== 0) {
      console.error(`[${name}] exited with code ${code}`);
    }
  });
  return child;
});

for (const proc of processes) {
  proc.on('error', (err) => console.error(err));
}

process.on('SIGINT', () => {
  for (const proc of processes) {
    proc.kill('SIGINT');
  }
  process.exit(0);
});
