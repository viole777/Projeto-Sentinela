'use strict';

// Reinicia o servidor do Sentinela no meio do `npm test` (CI).
//
// Motivo: o rate limit de login (authRateLimit em backend/server.js)
// permite 10 tentativas / 15 min por IP, em memoria. As quatro suites E2E
// fazem 15 logins a partir do mesmo runner (scripts/smoke-test.js 5 +
// tests/dispensing-e2e.test.js 3 + tests/warehouse-e2e.test.js 4 +
// tests/warehouse-integration-e2e.test.js 3), e o 11o login (ci.farmacia no
// warehouse) caia em HTTP 429. Reiniciar o servidor entre a dispensacao e
// o almoxarifado limpa o contador em memoria: 8 logins antes do restart e
// 7 depois. Uma quinta suite E2E com logins precisa entrar depois do
// restart (ou ganhar um segundo restart) para nao estourar o limite.
//
// Nada muda em producao: o limite continua 10 / 15 min e este script so
// roda dentro do `npm test`. Se o servidor nao foi iniciado pelo CI (sem
// /tmp/sentinela.pid), o script nao faz nada e sai com sucesso. A
// correcao estrutural de longo prazo e tornar o limite configuravel por
// ambiente (ou por usuario, nao so por IP) em backend/server.js.

const { spawn } = require('node:child_process');
const fs = require('node:fs');

const PID_FILE = process.env.SENTINELA_PID_FILE || '/tmp/sentinela.pid';
const LOG_FILE = process.env.SENTINELA_LOG_FILE || '/tmp/sentinela.log';
const BASE_URL = process.env.BASE_URL || 'http://localhost:3000';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForHealth(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${BASE_URL}/health`);
      if (response.ok) return true;
    } catch {
      // servidor ainda subindo
    }
    await sleep(1000);
  }
  return false;
}

async function main() {
  if (!fs.existsSync(PID_FILE)) {
    console.log('restart-server-for-ci: sem pid do servidor, nada a reiniciar.');
    return;
  }
  const pid = Number(fs.readFileSync(PID_FILE, 'utf8').trim());
  if (!Number.isInteger(pid) || pid <= 0) {
    throw new Error(`restart-server-for-ci: pid invalido em ${PID_FILE}`);
  }

  console.log(`restart-server-for-ci: parando servidor (pid ${pid})...`);
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    // ja tinha morrido
  }
  for (let i = 0; i < 15; i++) {
    if (!pidAlive(pid)) break;
    await sleep(1000);
  }
  if (pidAlive(pid)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // ja tinha morrido
    }
    await sleep(1000);
  }

  console.log('restart-server-for-ci: subindo servidor novamente...');
  // spawn() so aceita fd numerico (ou 'ignore'/'pipe'/'inherit') em
  // stdio: um fs.WriteStream tem fd === null ate o evento 'open', e
  // passa-lo quebra com "The argument 'stdio' is invalid" (o servidor
  // morria parado e nunca subia de novo). Abre o log de forma sincrona
  // e entrega o fd numerico; o filho herda a propria copia do fd, entao
  // o pai pode (e deve) fechar a sua logo apos o spawn.
  const logFd = fs.openSync(LOG_FILE, 'a');
  let child;
  try {
    child = spawn(process.execPath, ['backend/server.js'], {
      cwd: process.cwd(),
      detached: true,
      stdio: ['ignore', logFd, logFd],
    });
  } finally {
    fs.closeSync(logFd);
  }
  child.unref();
  fs.writeFileSync(PID_FILE, String(child.pid));

  if (!(await waitForHealth(30000))) {
    throw new Error('restart-server-for-ci: servidor nao respondeu /health em 30s');
  }
  console.log(`restart-server-for-ci: servidor no ar (pid ${child.pid}).`);
}

main().catch((error) => {
  console.error('restart-server-for-ci falhou:', error.message || error);
  process.exit(1);
});
