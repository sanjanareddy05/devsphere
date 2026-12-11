const { spawn, spawnSync } = require('child_process');
const path = require('path');

const root = path.resolve(__dirname, '..');
const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const dockerCmd = 'docker';
const infraArgs = ['compose', '-f', 'infra/docker-compose.yml', 'up', '-d', 'postgres', 'mongo', 'redis', 'kafka'];
const authServiceDir = path.join(root, 'services', 'auth-service');
const migrationScript = path.join(authServiceDir, 'scripts', 'db-migrate.js');
const processes = [];

async function runDatabaseMigration() {
  for (let attempt = 1; attempt <= 10; attempt += 1) {
    const result = spawnSync(process.execPath, [migrationScript], {
      cwd: authServiceDir,
      stdio: 'inherit',
    });
    if (result.status === 0) return;

    if (attempt < 10) {
      console.warn(`[database] Migration attempt ${attempt} failed; retrying in 2s.`);
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }

  throw new Error('Database migration failed after 10 attempts.');
}

async function start() {
  const dockerResult = spawnSync(dockerCmd, infraArgs, { cwd: root, stdio: 'inherit' });
  if (dockerResult.error) {
    console.warn('[infra] Docker could not start shared services; checking for an already-running database.');
  } else if (dockerResult.status !== 0) {
    console.warn('[infra] Shared services did not start cleanly; checking database readiness.');
  }

  await runDatabaseMigration();

  const commands = [
    { name: 'auth', cmd: npmCmd, args: ['run', 'auth'], cwd: root },
    { name: 'gateway', cmd: npmCmd, args: ['run', 'gateway'], cwd: root },
    { name: 'chat', cmd: npmCmd, args: ['run', 'chat'], cwd: root },
    { name: 'notifications', cmd: npmCmd, args: ['run', 'notifications'], cwd: root },
    { name: 'frontend', cmd: npmCmd, args: ['run', 'frontend'], cwd: root },
  ];

  if (process.env.ENABLE_FILE_SERVICE === 'true') {
    commands.splice(3, 0, { name: 'file', cmd: npmCmd, args: ['run', 'file'], cwd: root });
  }

  for (const { name, cmd, args, cwd } of commands) {
    const child = spawn(cmd, args, { cwd, stdio: 'inherit', shell: true });
    child.on('exit', (code) => {
      if (code !== 0) {
        console.error(`[${name}] exited with code ${code}`);
      }
    });
    child.on('error', (err) => console.error(`[${name}] failed to start:`, err));
    processes.push(child);
  }
}

start().catch((err) => {
  console.error('[startup] Could not initialize the development environment:', err);
  process.exitCode = 1;
});

process.on('SIGINT', () => {
  for (const proc of processes) {
    proc.kill('SIGINT');
  }
  process.exit(0);
});
