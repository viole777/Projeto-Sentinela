const express = require("express");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");

const multer = require("multer");

// Carrega variáveis de ambiente locais do arquivo .env (não é usado no Render —
// lá as variáveis são definidas nas Environment Variables do serviço).
// O arquivo .env é ignorado pelo Git; nunca insira chaves reais no código.
require("dotenv").config({ path: path.join(__dirname, "..", ".env"), quiet: true });

const app = express();
app.set("trust proxy", 1);
app.disable("x-powered-by");
const INLINE_CSP_HASHES = { scripts: new Set(), styles: new Set() };
function collectInlineCspHashes(directory) {
    for (const name of fs.readdirSync(directory, { withFileTypes: true })) {
        if (name.isDirectory()) continue;
        if (!name.name.endsWith(".html")) continue;
        const source = fs.readFileSync(path.join(directory, name.name), "utf8");
        for (const match of source.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)) {
            if (match[1].trim()) INLINE_CSP_HASHES.scripts.add(`'sha256-${crypto.createHash("sha256").update(match[1]).digest("base64")}'`);
        }
        for (const match of source.matchAll(/<style(?:\s[^>]*)?>([\s\S]*?)<\/style>/gi)) {
            if (match[1].trim()) INLINE_CSP_HASHES.styles.add(`'sha256-${crypto.createHash("sha256").update(match[1]).digest("base64")}'`);
        }
    }
}
collectInlineCspHashes(path.join(__dirname, "../frontend"));
app.use(helmet({
    contentSecurityPolicy: {
        directives: {
            defaultSrc: ["'self'"],
            scriptSrc: ["'self'", ...INLINE_CSP_HASHES.scripts],
            styleSrc: ["'self'", ...INLINE_CSP_HASHES.styles, "https://fonts.googleapis.com"],
            imgSrc: ["'self'", "data:", "blob:"],
            connectSrc: ["'self'"],
            fontSrc: ["'self'", "https://fonts.gstatic.com"],
            objectSrc: ["'none'"],
            baseUri: ["'self'"],
            frameAncestors: ["'none'"],
            formAction: ["'self'"],
        }
    },
    crossOriginEmbedderPolicy: false
}));
app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
    next();
});
app.use(express.json({ limit: "100kb" }));

const allowedOrigins = new Set(
    String(process.env.CORS_ALLOWED_ORIGINS || "")
        .split(",")
        .map(value => value.trim())
        .filter(Boolean)
);
app.use((req, res, next) => {
    const origin = req.get("origin");
    const requestOrigin = `${req.protocol}://${req.get("host")}`;
    const isSameOrigin = Boolean(origin && origin === requestOrigin);
    const isExplicitlyAllowed = Boolean(origin && allowedOrigins.has(origin));

    // Requisições same-origin são permitidas sem exigir duplicação do próprio
    // domínio em CORS_ALLOWED_ORIGINS. Origens externas continuam em allowlist.
    if (origin && !isSameOrigin && !isExplicitlyAllowed) {
        return res.status(403).json({ erro: "Origem não autorizada.", codigo: "CORS_ORIGIN_DENIED" });
    }

    if (origin) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Vary", "Origin");
        res.setHeader("Access-Control-Allow-Credentials", "true");
    }
    if (req.method === "OPTIONS") {
        res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type,Accept,X-Request-Id");
        return res.sendStatus(204);
    }
    if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method) && origin && !isSameOrigin && !isExplicitlyAllowed) {
        return res.status(403).json({ erro: "CSRF: origem incompatível.", codigo: "CSRF_ORIGIN_MISMATCH" });
    }
    return next();
});

const authRateLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { erro: "Muitas tentativas. Tente novamente mais tarde." }
});

const passwordRateLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 8,
    standardHeaders: true,
    legacyHeaders: false,
    message: { erro: "Muitas tentativas de redefinição. Aguarde e tente novamente." }
});

// Frontend legado: restauração operacional solicitada pelo projeto.
// React permanece disponível explicitamente em /app, sem assumir /, /login ou
// as rotas HTML existentes dos perfis.
const FRONTEND_V2_DIST = path.join(__dirname, "../frontend-v2/dist");
const hasFrontendV2 = fs.existsSync(path.join(FRONTEND_V2_DIST, "index.html"));
// Os arquivos compilados do frontend React são servidos na raiz para que
// /login, /assets e /brand usem a mesma aplicação e o mesmo design system.
app.use(express.static(FRONTEND_V2_DIST, { index: false }));
// Páginas legadas continuam disponíveis por seus caminhos próprios, mas não
// podem capturar "/" nem substituir o login React.
app.use(express.static(path.join(__dirname, "../frontend"), { index: false }));
app.get(["/tv", "/tv/"], (req, res) => {
    res.sendFile(path.join(__dirname, "../frontend/tv.html"));
});
app.get(["/", "/login", "/login/"], (req, res, next) => {
    if (!hasFrontendV2) return res.sendFile(path.join(__dirname, "../frontend/index.html"));
    return res.sendFile(path.join(FRONTEND_V2_DIST, "index.html"));
});
app.get(["/primeiro-acesso", "/primeiro-acesso/"], (req, res, next) => {
    if (!hasFrontendV2) return res.sendFile(path.join(__dirname, "../frontend/primeiro-acesso.html"));
    return res.sendFile(path.join(FRONTEND_V2_DIST, "index.html"));
});
app.get(["/recuperar-senha", "/recuperar-senha/"], (req, res, next) => {
    if (!hasFrontendV2) return res.sendFile(path.join(__dirname, "../frontend/recuperar-senha.html"));
    return res.sendFile(path.join(FRONTEND_V2_DIST, "index.html"));
});
app.use("/screenshots", express.static(path.join(__dirname, "../docs/screenshots")));

app.use("/app", express.static(FRONTEND_V2_DIST, { index: false }));
app.get(/^\/app(?:\/.*)?$/, (req, res, next) => {
    if (!hasFrontendV2) return next();
    res.sendFile(path.join(FRONTEND_V2_DIST, "index.html"));
});
app.get(["/relatorios/gerencial", "/faturamento/dashboard"], (req, res, next) => {
    if (!hasFrontendV2) return next();
    res.sendFile(path.join(FRONTEND_V2_DIST, "index.html"));
});



//uploads
const UPLOADS_DIR = path.join(__dirname, "uploads");
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

// camada de persistência unificada (JSON em dev / PostgreSQL em produção)
const { readDB, writeDB, ROLE_PERMISSIONS, store, usingPostgres, getPool, hydrate, checkDatabaseConnection } = require("./src/db");

// Health check operacional: o processo e o PostgreSQL precisam estar disponíveis.
app.get("/health", async (req, res) => {
    const startedAt = Date.now();
    if (!usingPostgres()) {
        return res.status(503).json({ status: "unhealthy", database: "not_configured", latencyMs: Date.now() - startedAt });
    }
    try {
        await checkDatabaseConnection();
        return res.status(200).json({ status: "ok", database: "connected", latencyMs: Date.now() - startedAt });
    } catch (error) {
        console.error("[health] database check failed:", error.message);
        return res.status(503).json({ status: "unhealthy", database: "unavailable", latencyMs: Date.now() - startedAt });
    }
});

// Sessões: cache em memória + persistência durável no PostgreSQL em produção,
// backend/sessions.json no dev sem DATABASE_URL. Mesma API do Map —
// get/set/delete continuam funcionando em todo o arquivo.
const sessions = require("./src/sessions");
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const PASSWORD_KEY_LENGTH = 64;

function normalizeRole(role) {
    const raw = String(role || "").trim().toLowerCase();
    const aliases = {
        cardiologista: "cardiologist",
        cardiologo: "cardiologist",
        cardiologist: "cardiologist",
        medico: "medico",
        enfermeiro: "enfermagem",
        enfermagem: "enfermagem",
        farmacia: "farmacia",
        recepcao: "recepcao",
        atendimento: "atendimento",
        triagem: "triagem",
        direcao: "direcao",
        admin: "admin"
    };
    return aliases[raw] || raw || "atendimento";
}

function permissionsFor(role) {
    const normalized = normalizeRole(role);
    if (ROLE_PERMISSIONS[normalized]) return ROLE_PERMISSIONS[normalized];
    return ROLE_PERMISSIONS[normalized?.toLowerCase()] || [];
}

function hashPassword(password) {
    const salt = crypto.randomBytes(16).toString("hex");
    const hash = crypto.scryptSync(String(password), salt, PASSWORD_KEY_LENGTH).toString("hex");
    return `scrypt$${salt}$${hash}`;
}

function hashToken(token) {
    return crypto.createHash("sha256").update(String(token)).digest("hex");
}

function verifyTokenHash(token, expectedHash) {
    if (!expectedHash || typeof expectedHash !== "string") return false;
    const hash = hashToken(token);
    return crypto.timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(expectedHash, "hex"));
}

function passwordMatches(password, storedPassword) {
    if (typeof storedPassword !== "string" || !storedPassword.startsWith("scrypt$")) {
        return false;
    }

    const [, salt, expectedHex] = storedPassword.split("$");
    if (!salt || !expectedHex) return false;

    const actual = crypto.scryptSync(String(password), salt, PASSWORD_KEY_LENGTH);
    const expected = Buffer.from(expectedHex, "hex");
    return expected.length === actual.length && crypto.timingSafeEqual(actual, expected);
}

async function permissionsForRole(role) {
    const normalized = normalizeRole(role);
    if (!usingPostgres()) return [...permissionsFor(normalized)];

    const pool = getPool();
    if (!pool) throw new Error("Banco de permissões indisponível");
    const result = await pool.query(
        `SELECT p.name
         FROM roles r
         JOIN role_permissions rp ON rp.role_id = r.id
         JOIN permissions p ON p.id = rp.permission_id
         WHERE r.name = $1
         ORDER BY p.name`,
        [normalized]
    );
    // Sem mapeamento no banco significa sem privilégios, nunca fallback permissivo.
    return result.rows.map(row => row.name);
}

// ── RBAC novo: requirePermission("prescriptions.write") ──
// O cargo vem da conta (role), o usuário NÃO escolhe no login.

// Middleware HTTP de autenticação e RBAC.
const { createAuthMiddleware } = require("./src/middleware/auth");
const { parseCookies, requireAuth, requirePermission } = createAuthMiddleware({
    sessions,
    normalizeRole,
    permissionsForRole,
    sessionTtlMs: SESSION_TTL_MS
});

//uploads: registrar a rota somente após requireAuth estar inicializado.
app.use("/uploads", requirePermission("files.read"), express.static(UPLOADS_DIR, { index: false, maxAge: "1h" }));

function validateCpf(cpf) {
    return /^\d{11}$/.test(String(cpf).replace(/\D/g, ""));
}

const MIME_TO_EXTENSION = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp"
};

const JPEG_SIGNATURE = [0xff, 0xd8, 0xff];
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const WEBP_SIGNATURE = [0x52, 0x49, 0x46, 0x46];

function detectImageSignature(buffer) {
    if (!buffer || buffer.length < 8) return null;
    const bytes = Buffer.from(buffer).subarray(0, 8);
    if (bytes.length >= JPEG_SIGNATURE.length && JPEG_SIGNATURE.every((byte, index) => bytes[index] === byte)) return ".jpg";
    if (PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)) return ".png";
    if (bytes.length >= 12 && bytes[0] === WEBP_SIGNATURE[0] && bytes[1] === WEBP_SIGNATURE[1] && bytes[2] === WEBP_SIGNATURE[2] && bytes[3] === WEBP_SIGNATURE[3]) {
        const riff = buffer.toString("ascii", 8, 12);
        if (riff === "WEBP") return ".webp";
    }
    return null;
}

const uploadFoto = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024, files: 1 },
    fileFilter: (req, file, cb) => {
        const allowed = Object.keys(MIME_TO_EXTENSION);
        if (!allowed.includes(file.mimetype)) {
            return cb(new Error("Arquivo inválido: tipo de imagem não permitido."));
        }
        // A extensão enviada pelo cliente não é confiável. A assinatura binária
        // será validada após o upload e o servidor definirá a extensão final.
        cb(null, true);
    }
});

// Serviços de infraestrutura e domínio
const { createAuditService } = require("./src/services/auditService");
const { createAlertService } = require("./src/services/alertService");
const audit = createAuditService({ readDB, writeDB });
const { ensureTVShape, registrarAlerta } = createAlertService({ readDB, writeDB });
const { safetyCheck } = require("./src/services/safetyEngine");
const { resumoIA } = require("./src/services/aiService");
// Escopo por unidade (BOLA/IDOR) para as rotas legadas: a unidade ativa vem
// da sessão (req.user.unit); registros sem unidade ou de outra unidade são
// negados (falha fechada). Ver backend/src/services/legacyScope.js.
const {
    requireActiveUnit,
    denyOutOfScope,
    patientInScope,
    filterByPatientScope,
    minimizeLegacyPatient,
    maskRecordCpf
} = require("./src/services/legacyScope");

//Login por e-mail institucional (novo) com compat para usuário legado.
// O backend identifica: usuário → cargo (role) → permissões → dashboard.
app.post("/login", authRateLimit, async (req, res) => {
    const db = readDB();

    const identificador = String(req.body.email || req.body.usuario || "").trim().toLowerCase();
    const senhaEnviada = req.body.senha;

    if (!identificador || senhaEnviada === undefined || senhaEnviada === null || String(senhaEnviada).length > 128) {
        return res.status(401).json({ erro: "Login inválido" });
    }

    const user = db.usuarios.find(u => {
        const candidates = [
            String(u.email || ""),
            String(u.usuario || ""),
            String(u.id || "")
        ].map(value => value.trim().toLowerCase());

        return candidates.includes(identificador);
    });

    if (!user) return res.status(401).json({ erro: "Login inválido" });
    if (user.ativo === false) return res.status(403).json({ erro: "Conta desativada" });
    if (!passwordMatches(senhaEnviada, user.senha)) return res.status(401).json({ erro: "Login inválido" });

    if (user.mustChangePassword) {
        return res.status(403).json({ erro: "primeiro_acesso", usuarioId: user.id || user.usuario });
    }

    const role = normalizeRole(user.role || user.tipo || "atendimento");
    const permissions = await permissionsForRole(role);

    const token = crypto.randomBytes(32).toString("hex");
    const session = {
        usuario: String(user.usuario || user.email),
        nome: user.nome || String(user.usuario || ""),
        email: user.email || null,
        tipo: role, role, permissions,
        setor: user.setor || null,
        unit: user.unit || user.unidade || user.setor || null,
        sector: user.sector || user.setor || null,
        theme: user.theme || "light",
        mustChangePassword: false,
        expiresAt: Date.now() + SESSION_TTL_MS
    };
    // O cookie só é emitido depois que a sessão foi persistida. Em produção,
    // requirePermission revalida no PostgreSQL a cada requisição protegida.
    try {
        await sessions.persist(token, session);
    } catch (sessionError) {
        // Log técnico sanitizado: não inclui token, senha, cookie, nem parâmetros SQL.
        console.error("[login] session persistence failed", {
            code: sessionError?.code || "UNKNOWN",
            constraint: sessionError?.constraint || null,
            table: sessionError?.table || null,
            message: String(sessionError?.message || "unknown").slice(0, 300)
        });
        return res.status(503).json({
            erro: "Não foi possível criar a sessão com segurança. Tente novamente.",
            codigo: "SESSION_PERSISTENCE_UNAVAILABLE"
        });
    }
    audit({ user: { usuario: String(user.usuario || user.email), tipo: role } }, "login", { role });
    const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
    res.setHeader("Set-Cookie", `sentinela_session=${token}; HttpOnly; SameSite=Strict; Max-Age=${SESSION_TTL_MS / 1000}; Path=/${secure}`);
    res.json({ usuario: String(user.usuario || user.email), nome: user.nome || "", email: user.email || null, role, tipo: role, permissions });
});

// Sessão atual → o frontend decide o dashboard pelo cargo (sem escolher perfil)
app.get("/me", async (req, res) => {
    const token = parseCookies(req.headers.cookie).sentinela_session;
    try {
        // /me é a primeira chamada do frontend e precisa distinguir sessão
        // inválida de indisponibilidade do armazenamento/autorização.
        const session = token ? await sessions.get(token) : null;
        if (!session) return res.status(401).json({ erro: "Autenticação necessária" });
        const role = session.role || session.tipo;
        let permissions;
        try {
            permissions = await permissionsForRole(role);
        } catch (_) {
            return res.status(503).json({
                erro: "Não foi possível validar as permissões. Tente novamente.",
                codigo: "AUTHORIZATION_UNAVAILABLE"
            });
        }
        return res.json({
            usuario: session.usuario, nome: session.nome || session.usuario,
            email: session.email || null, role, tipo: role,
            setor: session.setor || null,
            unit: session.unit || null,
            theme: session.theme || "light",
            permissions
        });
    } catch (_) {
        return res.status(503).json({
            erro: "O serviço de sessões está indisponível. Tente novamente.",
            codigo: "SESSION_STORE_UNAVAILABLE"
        });
    }
});

// Preferência de tema claro/escuro por usuário (vale em todos os dispositivos)
app.post("/me/tema", requireAuth(), async (req, res) => {
    const tema = String(req.body?.tema || "").trim().toLowerCase();
    if (!["light", "dark"].includes(tema)) {
        return res.status(400).json({ erro: "Tema inválido. Use \"light\" ou \"dark\"." });
    }

    req.user.theme = tema;

    // Persiste no JSON local (dev)
    try {
        const db = readDB();
        const user = (db.usuarios || []).find(u =>
            String(u.usuario || "").trim().toLowerCase() === String(req.user.usuario || "").trim().toLowerCase() ||
            (u.email && String(u.email).trim().toLowerCase() === String(req.user.email || "").trim().toLowerCase())
        );
        if (user) { user.theme = tema; writeDB(db); }
    } catch (_) { /* nunca deve quebrar o fluxo */ }

    // Persiste também no PostgreSQL (produção/Render)
    if (usingPostgres()) {
        try {
            await getPool().query(
                `UPDATE users SET theme = $2 WHERE LOWER(username) = LOWER($1) OR (email IS NOT NULL AND LOWER(email) = LOWER($1))`,
                [String(req.user.usuario), tema]
            );
        } catch (_) { /* idem */ }
    }

    audit(req, "tema_atualizado", { tema });
    res.json({ ok: true, tema });
});

// Recuperação de senha (fluxo com token). Nunca expõe o token em resposta.
app.post("/recuperar-senha", passwordRateLimit, (req, res) => {
    const db = readDB();
    const email = String(req.body.email || "").trim().toLowerCase();
    const user = db.usuarios.find(u => String(u.email || "").trim().toLowerCase() === email);

    if (!user) return res.json({ ok: true });

    const resetToken = crypto.randomBytes(24).toString("hex");
    user.resetToken = hashToken(resetToken);
    user.resetExpires = Date.now() + 60 * 60 * 1000;
    writeDB(db);
    audit({ user: { usuario: user.usuario, tipo: user.role || user.tipo } }, "recuperar_senha_solicitada", { email });

    if (process.env.NODE_ENV !== "production" && String(req.query.debug || "") === "1") {
        console.warn("DEBUG reset token emitido em ambiente não-prod: use apenas em desenvolvimento");
    }

    res.json({ ok: true });
});

app.post("/redefinir-senha", passwordRateLimit, (req, res) => {
    const db = readDB();
    const { token, novaSenha, confirmar } = req.body || {};
    if (!token || !novaSenha || novaSenha !== confirmar || String(novaSenha).length < 6) {
        return res.status(400).json({ erro: "Dados inválidos. Confira token e senhas (mín. 6 caracteres)." });
    }

    const user = (db.usuarios || []).find(u => {
        if (!u.resetToken || !u.resetExpires || u.resetExpires < Date.now()) return false;
        return verifyTokenHash(token, u.resetToken);
    });

    if (!user) return res.status(400).json({ erro: "Token inválido ou expirado" });

    user.senha = hashPassword(novaSenha);
    user.resetToken = null;
    user.resetExpires = null;
    user.mustChangePassword = false;
    writeDB(db);
    audit({ user: { usuario: user.usuario, tipo: user.role || user.tipo } }, "senha_redefinida", {});
    res.json({ ok: true });
});

// Primeiro acesso (funcionário novo define a senha usando a senha temporária)
app.post("/primeiro-acesso", passwordRateLimit, (req, res) => {
    const db = readDB();
    const { usuarioId, senhaTemporaria, novaSenha, confirmar } = req.body || {};
    const user = db.usuarios.find(u => String(u.id || u.usuario) === String(usuarioId));

    if (!user) return res.status(404).json({ erro: "Conta não encontrada" });
    if (!user.mustChangePassword) return res.status(403).json({ erro: "Acesso negado" });
    if (!senhaTemporaria || !user.senhaTemporariaHash) {
        return res.status(400).json({ erro: "Senha temporária obrigatória" });
    }
    if (user.senhaTemporariaExpiraEm && Number(user.senhaTemporariaExpiraEm) < Date.now()) {
        return res.status(400).json({ erro: "Senha temporária expirada. Solicite ao administrador uma nova conta ou redefinição." });
    }
    if (!passwordMatches(String(senhaTemporaria), user.senhaTemporariaHash)) {
        return res.status(401).json({ erro: "Credenciais inválidas" });
    }
    if (!novaSenha || novaSenha !== confirmar || String(novaSenha).length < 6) {
        return res.status(400).json({ erro: "Senha inválida (mín. 6 caracteres e confirmação igual)." });
    }

    user.senha = hashPassword(novaSenha);
    user.senhaTemporariaHash = null;
    user.senhaTemporariaExpiraEm = null;
    user.mustChangePassword = false;
    user.resetToken = null;
    user.resetExpires = null;
    writeDB(db);
    res.json({ ok: true, role: user.role || user.tipo });
});

// Redefinição administrativa de senha: a nova senha nunca é devolvida nem registrada em logs.
app.put("/admin/usuarios/:usuario/senha", requirePermission("users.write"), passwordRateLimit, async (req, res) => {
    const username = String(req.params.usuario || "").trim().toLowerCase();
    const { novaSenha, confirmar } = req.body || {};
    if (!username || typeof novaSenha !== "string" || novaSenha.length < 8 || novaSenha.length > 128 || novaSenha !== confirmar) {
        return res.status(400).json({ erro: "Informe senhas iguais com pelo menos 8 caracteres." });
    }
    const db = readDB();
    const user = (db.usuarios || []).find(u => String(u.usuario || "").trim().toLowerCase() === username);
    if (!user) return res.status(404).json({ erro: "Usuário não encontrado." });
    user.senha = hashPassword(novaSenha);
    user.senhaTemporariaHash = null;
    user.senhaTemporariaExpiraEm = null;
    user.mustChangePassword = false;
    user.resetToken = null;
    user.resetExpires = null;
    writeDB(db);
    // Trocar a senha revoga todas as sessões existentes dessa conta.
    await sessions.deleteForUser(user.usuario, user.email);
    audit(req, "senha_redefinida_admin", { usuario: user.usuario });
    res.json({ ok: true, usuario: user.usuario });
});

//atendimento/admissão (cria paciente por CPF; evita duplicados) + salva imagem
// Perfil cardiovascular estendido (item 1 da spec de cardiologia).
app.post("/atendimento", requirePermission("appointments.write"), uploadFoto.single("foto"), (req, res) => {
    const db = readDB();
    const unit = requireActiveUnit(req, res);
    if (!unit) return;

    const nome = String(req.body.nome || "").trim();
    const cpf = String(req.body.cpf || "").replace(/\D/g, "");
    const tipo = String(req.body.tipo || "").trim();

    if (!nome || nome.length > 120 || !validateCpf(cpf)) {
        return res.status(400).json({ erro: "Nome e CPF são obrigatórios" });
    }

    const file = req.file;
    let imagemCaminho = null;
    if (file) {
        const detectedExtension = detectImageSignature(file.buffer);
        const expectedExtension = MIME_TO_EXTENSION[file.mimetype];
        if (!expectedExtension || !detectedExtension || expectedExtension !== detectedExtension) {
            return res.status(400).json({ erro: "Arquivo rejeitado: imagem inválida ou corrompida." });
        }
        const finalName = `${crypto.randomBytes(16).toString("hex")}${expectedExtension}`;
        const savedPath = path.join(UPLOADS_DIR, finalName);
        fs.writeFileSync(savedPath, file.buffer);
        imagemCaminho = `/uploads/${finalName}`;
    }

    // perfil cardiovascular + contatos (merge com o que já existir)
    const perfil = {
        dataNascimento: String(req.body.dataNascimento || "").slice(0, 10) || null,
        sexo: String(req.body.sexo || "").slice(0, 20) || null,
        telefone: String(req.body.telefone || "").slice(0, 30) || null,
        email: String(req.body.email || "").slice(0, 80) || null,
        endereco: String(req.body.endereco || "").slice(0, 200) || null,
        nomeMae: String(req.body.nomeMae || "").slice(0, 120) || null,
        estadoCivil: String(req.body.estadoCivil || "").slice(0, 30) || null,
        contatoEmergencia: String(req.body.contatoEmergencia || "").slice(0, 120) || null,
        hipertensao: req.body.hipertensao === "SIM",
        diabetes: req.body.diabetes === "SIM",
        dislipidemia: req.body.dislipidemia === "SIM",
        tabagismo: req.body.tabagismo === "SIM",
        sedentarismo: req.body.sedentarismo === "SIM",
        obesidade: req.body.obesidade === "SIM",
        infartoPrevio: req.body.infartoPrevio === "SIM",
        avcPrevio: req.body.avcPrevio === "SIM",
        arritmias: req.body.arritmias === "SIM",
        insuficienciaCardiaca: req.body.insuficienciaCardiaca === "SIM",
        doencaCoronariana: req.body.doencaCoronariana === "SIM",
        cirurgiasCardiacas: String(req.body.cirurgiasCardiacas || "").slice(0, 300) || null,
        alergias: String(req.body.alergias || "").slice(0, 300) || null,
        medicamentosAtuais: String(req.body.medicamentosAtuais || "").slice(0, 500) || null,
        marcapasso: req.body.marcapasso === "SIM",
        desfibrilador: req.body.desfibrilador === "SIM",
        proteses: String(req.body.proteses || "").slice(0, 300) || null,
        historicoFamiliar: String(req.body.historicoFamiliar || "").slice(0, 500) || null
    };

    let paciente = db.pacientes.find(p => String(p.cpf) === cpf);
    if (!paciente) {
        paciente = {
            id: Date.now(),
            nome,
            cpf,
            tipo,
            perfil,
            unidade: unit,
            status: "triagem",
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        };
        db.pacientes.push(paciente);
    } else {
        if (paciente.unidade && String(paciente.unidade) !== unit) {
            audit(req, "atendimento_acesso_negado", { pacienteId: paciente.id, motivo: "fora_da_unidade_ativa" });
            return denyOutOfScope(res);
        }
        if (!paciente.unidade) paciente.unidade = unit;
        paciente.nome = nome;
        paciente.tipo = tipo || paciente.tipo;
        paciente.perfil = { ...(paciente.perfil || {}), ...Object.fromEntries(Object.entries(perfil).filter(([, v]) => v !== null && v !== "")) };
        if (perfil.alergias) paciente.perfil.alergias = perfil.alergias;
        paciente.status = "triagem";
        paciente.updatedAt = new Date().toISOString();
    }

    const atendimento = {
        id: Date.now(),
        pacienteId: paciente.id,
        pacienteCpf: paciente.cpf,
        pacienteNome: paciente.nome,
        tipo: paciente.tipo,
        imagem: imagemCaminho,
        createdAt: new Date().toISOString()
    };
    db.atendimentos.push(atendimento);

    writeDB(db);
    res.json(paciente);
});



//triagem com prioridade automatica (vincula paciente via cpf e salva pacienteId)
app.post("/triagem", requirePermission("triage.write"), (req, res) => {
    const db = readDB();
    const unit = requireActiveUnit(req, res);
    if (!unit) return;

    const pacienteCpf = String(req.body.pacienteCpf || "").trim();
    const paciente = db.pacientes.find(p => String(p.cpf) === pacienteCpf);

    if (!paciente) {
        return res.status(400).json({ erro: "Paciente não encontrado para o CPF informado" });
    }
    if (!patientInScope(paciente, unit)) {
        audit(req, "triagem_acesso_negado", { pacienteId: paciente.id, motivo: "fora_da_unidade_ativa" });
        return denyOutOfScope(res);
    }

    let risco = String(req.body.risco || "verde").trim().toLowerCase();
    if (!["verde", "amarelo", "vermelho"].includes(risco)) risco = "verde";

    //regra automatica (apoio — não diagnostica; decisão é do profissional)
    const tempRaw = req.body.temperatura;
    const temperaturaNum = tempRaw === "" || tempRaw == null ? NaN : Number(tempRaw);
    const temTemp = !Number.isNaN(temperaturaNum);
    if (temTemp && temperaturaNum > 39) risco = "vermelho";
    else if (temTemp && temperaturaNum < 36 && risco !== "vermelho") risco = "amarelo";

    // ── Triagem cardiológica: PA, FC, SpO2, FR + sintomas ──
    const pas = req.body.pas === "" || req.body.pas == null ? null : Number(req.body.pas);
    const pad = req.body.pad === "" || req.body.pad == null ? null : Number(req.body.pad);
    const fc = req.body.fc === "" || req.body.fc == null ? null : Number(req.body.fc);
    const spo2 = req.body.spo2 === "" || req.body.spo2 == null ? null : Number(req.body.spo2);
    const fr = req.body.fr === "" || req.body.fr == null ? null : Number(req.body.fr);
    const boolOf = (v) => v === true || v === "true" || v === "sim" || v === "SIM" || v === 1 || v === "1";
    const sint = {
        dorToracica: boolOf(req.body.dorToracica),
        faltaAr: boolOf(req.body.faltaAr),
        tontura: boolOf(req.body.tontura),
        palpitacoes: boolOf(req.body.palpitacoes),
        desmaio: boolOf(req.body.desmaio)
    };
    // sinais que merecem atenção imediata → elevam prioridade (sem diagnosticar)
    const sinalCardioCritico =
        (pas != null && !Number.isNaN(pas) && (pas >= 180 || pas <= 90)) ||
        (pad != null && !Number.isNaN(pad) && pad >= 110) ||
        (fc != null && !Number.isNaN(fc) && (fc >= 110 || fc <= 45)) ||
        (spo2 != null && !Number.isNaN(spo2) && spo2 < 94) ||
        sint.dorToracica || sint.faltaAr || sint.desmaio;
    if (sinalCardioCritico) risco = "vermelho";

    const triagem = {
        id: Date.now(),
        pacienteId: paciente.id,
        pacienteCpf: paciente.cpf,
        pacienteNome: paciente.nome,

        nome: String(req.body.nome || "").trim(),
        sintomas: String(req.body.sintomas || "").trim(),
        temperatura: temTemp ? temperaturaNum : (req.body.temperatura ?? null),
        // campos cardiológicos
        pas: pas != null && !Number.isNaN(pas) ? pas : null,
        pad: pad != null && !Number.isNaN(pad) ? pad : null,
        fc: fc != null && !Number.isNaN(fc) ? fc : null,
        spo2: spo2 != null && !Number.isNaN(spo2) ? spo2 : null,
        fr: fr != null && !Number.isNaN(fr) ? fr : null,
        dorToracica: sint.dorToracica,
        faltaAr: sint.faltaAr,
        tontura: sint.tontura,
        palpitacoes: sint.palpitacoes,
        desmaio: sint.desmaio,
        alergia: String(req.body.alergia ?? "").trim() || "não informada",
        risco,
        atencaoCardio: sinalCardioCritico,
        status: "aguardando_medico",
        createdAt: new Date().toISOString()
    };

    db.triagens.push(triagem);

    // atualiza status do paciente
    paciente.status = "aguardando_medico";
    paciente.updatedAt = new Date().toISOString();

    writeDB(db);
    audit(req, "triagem_criada", { pacienteCpf: paciente.cpf, risco, atencaoCardio: sinalCardioCritico });
    if (sinalCardioCritico) {
        registrarAlerta(req, {
            paciente, nivel: "ALTO", regra: "sinal_cardio",
            mensagem: "Os dados registrados apresentam sinais que exigem avaliação clínica imediata.",
            contexto: { triagemId: triagem.id, pas: triagem.pas, pad: triagem.pad, fc: triagem.fc, spo2: triagem.spo2, sintomas: sint }
        });
    }
    res.json(triagem);
});


//triagem para medico (com dados do atendimento via CPF)
app.get("/triagem", requirePermission("triage.read"), (req, res) => {
    const db = readDB();
    const unit = requireActiveUnit(req, res);
    if (!unit) return;

    const triagens = filterByPatientScope(db.triagens || [], db, unit).map(t => {
        const atendimento = (db.atendimentos || []).find(a => String(a.pacienteCpf) === String(t.pacienteCpf));
        return { ...t, atendimento };
    });

    res.json(triagens);
});


//compatibilidade (algumas telas podem chamar /triagens)
app.get("/triagens", requirePermission("triage.read"), (req, res) => {
    const db = readDB();
    const unit = requireActiveUnit(req, res);
    if (!unit) return;
    res.json(filterByPatientScope(db.triagens || [], db, unit));
});

// Fila clínica do médico: expõe somente os campos necessários ao atendimento.
// A consulta não concede acesso à tela nem ao histórico completo de triagem.
app.get("/consultas/fila", requirePermission("consultations.queue.read"), (req, res) => {
    const db = readDB();
    const unit = requireActiveUnit(req, res);
    if (!unit) return;
    const queue = filterByPatientScope(db.triagens || [], db, unit)
        .filter(item => String(item.status || "").toLowerCase() === "aguardando_medico")
        .map(item => ({
            triageId: item.id,
            pacienteId: item.pacienteId,
            pacienteNome: item.pacienteNome,
            sintomas: item.sintomas || "",
            risco: item.risco || null,
            temperatura: item.temperatura ?? null,
            pas: item.pas ?? null,
            pad: item.pad ?? null,
            fc: item.fc ?? null,
            spo2: item.spo2 ?? null,
            fr: item.fr ?? null,
            createdAt: item.createdAt || null
        }));
    return res.json(queue);
});

// Fila e painel de chamada: triagens abertas da unidade ativa, para os
// perfis de acolhimento/atendimento (queue.call). Antes não existia rota
// para este módulo e a tela exibia "Módulo em preparação" sem chamar API.
app.get("/fila", requirePermission("queue.call"), (req, res) => {
    const db = readDB();
    const unit = requireActiveUnit(req, res);
    if (!unit) return;
    const priority = (risco) => ({ vermelho: 0, amarelo: 1, verde: 2 })[String(risco || "").toLowerCase()] ?? 3;
    const rows = filterByPatientScope(db.triagens || [], db, unit)
        .filter(item => String(item.status || "").toLowerCase() !== "encerrada")
        .sort((a, b) => priority(a.risco) - priority(b.risco) || String(a.createdAt || "").localeCompare(String(b.createdAt || "")))
        .map(item => ({
            id: item.id,
            paciente: item.pacienteNome || "Paciente",
            prioridade: item.risco || "—",
            entrada: item.createdAt || null,
            status: item.status || "—",
            setor: unit
        }));
    return res.json(rows);
});

// Encerramento da triagem preserva o histórico clínico e seus vínculos.
app.post("/triagem/:id/encerrar", requirePermission("triage.close"), (req, res) => {
    const role = normalizeRole(req.user?.role || req.user?.tipo || "");
    if (!["triagem", "enfermagem"].includes(role)) {
        return res.status(403).json({ erro: "Somente os perfis responsáveis pelo acolhimento podem encerrar uma triagem." });
    }

    const motivo = String(req.body.motivo || "").trim();
    if (motivo.length < 10 || motivo.length > 500) {
        return res.status(400).json({ erro: "Informe um motivo de encerramento entre 10 e 500 caracteres." });
    }

    const db = readDB();
    const unit = requireActiveUnit(req, res);
    if (!unit) return;
    const triagem = (db.triagens || []).find(t => String(t.id) === String(req.params.id));
    if (!triagem) return res.status(404).json({ erro: "Triagem não encontrada." });
    const paciente = (db.pacientes || []).find(p => String(p.cpf) === String(triagem.pacienteCpf));
    if (!patientInScope(paciente, unit)) {
        audit(req, "triagem_acesso_negado", { triagemId: triagem.id, motivo: "fora_da_unidade_ativa" });
        return denyOutOfScope(res);
    }
    if (String(triagem.status || "").toLowerCase() === "encerrada") {
        return res.status(409).json({ erro: "Esta triagem já está encerrada." });
    }

    triagem.status = "encerrada";
    triagem.motivoEncerramento = motivo;
    triagem.encerradaPor = req.user.usuario;
    triagem.encerradaEm = new Date().toISOString();

    writeDB(db);
    audit(req, "triagem_encerrada", { triagemId: triagem.id, motivo });
    return res.json({ ok: true, triagem });
});

// Exclusão física de triagem e de registros vinculados é proibida.
app.delete("/triagem", requirePermission("triage.close"), (req, res) => {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({
        erro: "Triagens são registros clínicos históricos e não podem ser excluídas. Use o fluxo de encerramento.",
        codigo: "CLINICAL_RECORD_IMMUTABLE"
    });
});


//tabela de atendimentos por CPF (para triagem.html)
app.get("/atendimentos", requirePermission("appointments.read"), (req, res) => {
    const db = readDB();
    const unit = requireActiveUnit(req, res);
    if (!unit) return;
    const cpf = String(req.query.cpf || "").trim();
    if (cpf) {
        const paciente = (db.pacientes || []).find(p => String(p.cpf) === cpf);
        if (paciente && !patientInScope(paciente, unit)) {
            audit(req, "atendimentos_acesso_negado", { pacienteId: paciente.id, motivo: "fora_da_unidade_ativa" });
            return denyOutOfScope(res);
        }
    }
    const list = cpf ? db.atendimentos.filter(a => String(a.pacienteCpf) === cpf) : db.atendimentos;
    res.json(filterByPatientScope(list, db, unit));
});

app.get("/atendimentos-casa", requirePermission("homecare.read"), (req, res) => {
    const db = readDB();
    const unit = requireActiveUnit(req, res);
    if (!unit) return;
    const list = filterByPatientScope(db.atendimentosCasa || [], db, unit).slice().reverse();
    res.json(list);
});

app.post("/atendimento-casa", requirePermission("homecare.write"), (req, res) => {
    const db = readDB();
    const unit = requireActiveUnit(req, res);
    if (!unit) return;
    const cpf = String(req.body.pacienteCpf || "").replace(/\D/g, "");
    const paciente = db.pacientes.find(p => String(p.cpf) === cpf);

    if (!paciente) {
        return res.status(404).json({ erro: "Paciente não encontrado para o CPF informado" });
    }
    if (!patientInScope(paciente, unit)) {
        audit(req, "atendimento_casa_acesso_negado", { pacienteId: paciente.id, motivo: "fora_da_unidade_ativa" });
        return denyOutOfScope(res);
    }

    const endereco = String(req.body.endereco || paciente.perfil?.endereco || "").trim() || "Endereço não informado";
    const motivo = String(req.body.motivo || "").trim();
    const observacoes = String(req.body.observacoes || "").trim();
    const dataAtendimento = String(req.body.dataAtendimento || new Date().toISOString()).slice(0, 16);
    const status = String(req.body.status || "agendado").trim().toLowerCase() || "agendado";

    const registro = {
        id: Date.now(),
        pacienteId: paciente.id,
        pacienteCpf: paciente.cpf,
        pacienteNome: paciente.nome,
        endereco,
        motivo: motivo || "Atendimento domiciliar agendado",
        observacoes: observacoes || "Paciente encaminhado para atendimento em casa.",
        dataAtendimento,
        status,
        criadoPor: req.user.usuario,
        createdAt: new Date().toISOString()
    };

    db.atendimentosCasa.push(registro);
    writeDB(db);
    audit(req, "atendimento_casa_criado", { pacienteCpf: paciente.cpf, status, dataAtendimento });
    res.json(registro);
});

app.post("/atendimento-casa/:id/concluir", requirePermission("homecare.complete"), (req, res) => {
    const db = readDB();
    const unit = requireActiveUnit(req, res);
    if (!unit) return;
    const registro = (db.atendimentosCasa || []).find(item => Number(item.id) === Number(req.params.id));

    if (!registro) {
        return res.status(404).json({ erro: "Atendimento domiciliar não encontrado" });
    }
    const paciente = (db.pacientes || []).find(p => String(p.cpf) === String(registro.pacienteCpf));
    if (!patientInScope(paciente, unit)) {
        audit(req, "atendimento_casa_acesso_negado", { atendimentoId: registro.id, motivo: "fora_da_unidade_ativa" });
        return denyOutOfScope(res);
    }

    registro.status = "concluido";
    registro.concluidoPor = req.user.usuario;
    registro.concluidoEm = new Date().toISOString();
    writeDB(db);
    audit(req, "atendimento_casa_concluido", { atendimentoId: registro.id, pacienteCpf: registro.pacienteCpf });
    res.json(registro);
});


//consulta (vincula paciente por cpf, se vier; senão tenta usar pacienteId)
// Passa pelo Safety Engine antes de confirmar — sem diagnosticar, só aponta.
app.post("/consulta", requirePermission("consultations.write"), (req, res) => {
    const db = readDB();
    const unit = requireActiveUnit(req, res);
    if (!unit) return;

    const requestedTriageId = String(req.body.triageId ?? "").trim();
    let triagem = requestedTriageId
        ? (db.triagens || []).find(item => String(item.id) === requestedTriageId) || null
        : null;
    if (requestedTriageId && !triagem) {
        return res.status(404).json({ erro: "Triagem não encontrada.", codigo: "TRIAGE_NOT_FOUND" });
    }
    if (triagem && String(triagem.status || "").toLowerCase() !== "aguardando_medico") {
        return res.status(409).json({ erro: "Esta triagem não está mais disponível para atendimento.", codigo: "TRIAGE_NOT_PENDING" });
    }

    const pacienteCpf = String(triagem?.pacienteCpf || req.body.pacienteCpf || "").trim();
    const pacienteId = triagem?.pacienteId || req.body.pacienteId;
    let paciente;
    if (triagem) {
        paciente = db.pacientes.find(p => String(p.cpf) === String(triagem.pacienteCpf));
    } else {
        if (pacienteId) paciente = db.pacientes.find(p => Number(p.id) === Number(pacienteId));
        if (!paciente && pacienteCpf) paciente = db.pacientes.find(p => String(p.cpf) === pacienteCpf);
    }
    if (!paciente) return res.status(400).json({ erro: "Paciente não encontrado para a consulta" });
    if (!patientInScope(paciente, unit)) {
        audit(req, "consulta_acesso_negado", { pacienteId: paciente.id, motivo: "fora_da_unidade_ativa" });
        return denyOutOfScope(res);
    }

    if (!triagem) {
        triagem = (db.triagens || []).slice().reverse().find(t => String(t.pacienteCpf) === String(paciente.cpf)) || null;
    }
    if (triagem && String(triagem.status || "").toLowerCase() === "atendida") {
        return res.status(409).json({ erro: "Esta triagem já foi vinculada a uma consulta.", codigo: "TRIAGE_ALREADY_ATTENDED" });
    }

    const prescricao = {
        diagnostico: String(req.body.diagnostico || "").trim(),
        medicacao: String(req.body.medicacao || "").trim(),
        obs: String(req.body.obs || "").trim()
    };

    // ── Safety Engine ──
    const achados = safetyCheck({ paciente, triagem, prescricao });
    const alertasCriticos = achados.filter(item => item.nivel === "CRITICO");
    if (alertasCriticos.length) {
        return res.status(409).json({
            erro: "Prescrição bloqueada: alertas críticos exigem revisão clínica estruturada e aprovada antes de prosseguir.",
            codigo: "CRITICAL_SAFETY_BLOCKED",
            alertas: alertasCriticos
        });
    }

    const consulta = {
        id: Date.now(),
        pacienteId: paciente.id,
        pacienteCpf: paciente.cpf,
        pacienteNome: paciente.nome,

        diagnostico: prescricao.diagnostico,
        medicacao: prescricao.medicacao,
        obs: prescricao.obs,
        triagemId: triagem?.id || null,
        safety: achados,
        createdAt: new Date().toISOString(),
        createdBy: req.user.usuario,
        status: "finalizado"
    };

    db.consultas.push(consulta);

    // atualiza status do paciente (opcional)
    paciente.status = "em_consulta";
    paciente.updatedAt = new Date().toISOString();
    if (triagem && String(triagem.status || "").toLowerCase() !== "encerrada") {
        triagem.status = "atendida";
        triagem.atendidaPor = req.user.usuario;
        triagem.atendidaEm = new Date().toISOString();
    }

    writeDB(db);
    audit(req, "consulta_criada", { pacienteCpf: paciente.cpf, consultaId: consulta.id, achados: achados.length });
    const gerados = achados.map(a => registrarAlerta(req, { paciente, nivel: a.nivel, regra: a.regra, mensagem: a.mensagem, contexto: { ...a.contexto, consultaId: consulta.id } }));
    res.json({ ...consulta, alertasGerados: gerados });
});

// prévia do Safety Engine (médico confere ANTES de confirmar a prescrição)
app.post("/safety/preview", requirePermission("prescriptions.validate"), (req, res) => {
    const db = readDB();
    const unit = requireActiveUnit(req, res);
    if (!unit) return;
    const cpf = String(req.body.pacienteCpf || "").trim();
    const paciente = db.pacientes.find(p => String(p.cpf) === cpf);
    if (!paciente) return res.status(400).json({ erro: "Paciente não encontrado" });
    if (!patientInScope(paciente, unit)) {
        audit(req, "safety_preview_acesso_negado", { pacienteId: paciente.id, motivo: "fora_da_unidade_ativa" });
        return denyOutOfScope(res);
    }
    const triagem = (db.triagens || []).slice().reverse().find(t => String(t.pacienteCpf) === cpf) || null;
    const achados = safetyCheck({
        paciente, triagem,
        prescricao: { diagnostico: req.body.diagnostico, medicacao: req.body.medicacao, obs: req.body.obs }
    });
    res.json({ achados });
});

//finalizar atendimento (alta ou internar) e remover da triagem/painel
app.post("/finalizar", requirePermission("consultations.finalize"), (req, res) => {
    const db = readDB();
    const unit = requireActiveUnit(req, res);
    if (!unit) return;

    const acao = String(req.body.acao || "").trim(); // "alta" | "internar"
    const pacienteCpf = String(req.body.pacienteCpf || "").trim();
    const pacienteId = req.body.pacienteId;

    if (!acao || !pacienteCpf) {
        return res.status(400).json({ erro: "acao e pacienteCpf são obrigatórios" });
    }

    // encontra triagem ativa do paciente pelo CPF
    const triagem = (db.triagens || []).find(t => String(t.pacienteCpf) === String(pacienteCpf));
    const triagemId = triagem?.id;

    let paciente = null;
    if (pacienteId) {
        paciente = (db.pacientes || []).find(p => p.id === pacienteId);
    }
    if (!paciente) {
        paciente = (db.pacientes || []).find(p => String(p.cpf) === String(pacienteCpf));
    }

    if (!paciente) {
        return res.status(400).json({ erro: "Paciente não encontrado" });
    }
    if (!patientInScope(paciente, unit)) {
        audit(req, "finalizar_acesso_negado", { pacienteId: paciente.id, motivo: "fora_da_unidade_ativa" });
        return denyOutOfScope(res);
    }

    // atualiza status do paciente
    if (acao === "alta") {
        paciente.status = "alta";
    } else if (acao === "internar") {
        paciente.status = "internado";
    } else {
        return res.status(400).json({ erro: "acao inválida (use alta ou internar)" });
    }
    paciente.updatedAt = new Date().toISOString();

    // opcional: registra internação (estrutura existe no db.js)
    if (acao === "internar") {
        if (Array.isArray(db.internacoes)) {
            db.internacoes.push({
                id: Date.now(),
                pacienteId: paciente.id,
                pacienteCpf: paciente.cpf,
                pacienteNome: paciente.nome,
                triagemId: triagemId,
                doc: req.body.internacaoDoc || null,
                createdAt: new Date().toISOString()
            });
        }
    }

    // remove triagem do painel usando a mesma lógica da rota DELETE /triagem
   if (triagemId) {

    // Remove somente a triagem da fila ativa.
    //
    // CONSULTAS e ATENDIMENTOS são histórico.
    // Eles nunca devem ser apagados ao finalizar.

    db.triagens =
        (db.triagens || []).filter(
            t =>
                Number(t.id) !==
                Number(triagemId)
        );
}

    writeDB(db);
    res.json({ ok: true, removedTriagemId: triagemId || null, pacienteStatus: paciente.status });
});

// prontuário integrado (paciente + triagens + consultas + atendimentos + alertas)
app.get("/prontuario/:cpf", requirePermission("records.read"), (req, res) => {
    const db = readDB();
    const unit = requireActiveUnit(req, res);
    if (!unit) return;
    const cpf = String(req.params.cpf || "").trim();
    const paciente = db.pacientes.find(p => String(p.cpf) === cpf);
    if (!paciente) return res.status(404).json({ erro: "Paciente não encontrado" });
    if (!patientInScope(paciente, unit)) {
        audit(req, "prontuario_acesso_negado", { pacienteId: paciente.id, motivo: "fora_da_unidade_ativa" });
        return denyOutOfScope(res);
    }
    const permissions = req.user?.permissions || [];
    const triagens = (db.triagens || []).filter(t => String(t.pacienteCpf) === cpf).map(item => maskRecordCpf(item, permissions));
    const consultas = (db.consultas || []).filter(c => String(c.pacienteCpf) === cpf).map(item => maskRecordCpf(item, permissions));
    const atendimentos = (db.atendimentos || []).filter(a => String(a.pacienteCpf) === cpf).map(item => maskRecordCpf(item, permissions));
    const alertas = (db.alertas || []).filter(a => String(a.pacienteCpf) === cpf).map(item => maskRecordCpf(item, permissions));
    audit(req, "prontuario_visualizado", { pacienteCpf: cpf });
    res.json({ paciente: minimizeLegacyPatient(paciente, permissions), triagens, consultas, atendimentos, alertas });
});

// lista de pacientes (para fila / emergência / busca)
app.get("/pacientes", requirePermission("patients.read"), (req, res) => {
    const db = readDB();
    const unit = requireActiveUnit(req, res);
    if (!unit) return;
    const permissions = req.user?.permissions || [];
    const q = String(req.query.q || "").toLowerCase();
    let list = (db.pacientes || []).filter(p => patientInScope(p, unit));
    if (q) list = list.filter(p => String(p.nome || "").toLowerCase().includes(q) || String(p.cpf || "").includes(q));
    res.json(list.slice(-100).reverse().map(p => minimizeLegacyPatient(p, permissions)));
});

// ── IA assistente: resumo do prontuário + possíveis inconsistências ──
// Não diagnostica. Aponta registros que merecem revisão pelo profissional.
app.get("/ia/resumo/:cpf", requirePermission("ai.read"), async (req, res) => {
    const db = readDB();
    const cpf = String(req.params.cpf || "").replace(/\D/g, "");
    if (!/^\d{11}$/.test(cpf)) {
        return res.status(400).json({ erro: "Informe um CPF válido com 11 dígitos." });
    }
    const unit = requireActiveUnit(req, res);
    if (!unit) return;
    const normalizeCpf = value => String(value || "").replace(/\D/g, "");
    const paciente = (db.pacientes || []).find(p => normalizeCpf(p.cpf) === cpf);
    if (!paciente) return res.status(404).json({ erro: "Paciente não encontrado" });
    if (!patientInScope(paciente, unit)) {
        audit(req, "ia_resumo_acesso_negado", { pacienteId: paciente.id, motivo: "fora_da_unidade_ativa" });
        return denyOutOfScope(res);
    }
    const triagens = (db.triagens || []).filter(t => normalizeCpf(t.pacienteCpf) === cpf);
    const consultas = (db.consultas || []).filter(c => normalizeCpf(c.pacienteCpf) === cpf);
    const atendimentos = (db.atendimentos || []).filter(a => normalizeCpf(a.pacienteCpf) === cpf);
    const out = await resumoIA(paciente, triagens, consultas, atendimentos, req.user);
    // A trilha registra o identificador interno, nunca o CPF do paciente.
    audit(req, "ia_resumo", { pacienteId: paciente.id || null });
    res.json({
        pacienteNome: paciente.nome || "Paciente",
        ...out,
        aviso: "Apoio à decisão. Não substitui avaliação clínica."
    });
});

// ── Alertas ──
app.get("/alertas", requirePermission("alerts.read"), (req, res) => {
    const db = ensureTVShape(readDB());
    const unit = requireActiveUnit(req, res);
    if (!unit) return;
    const permissions = req.user?.permissions || [];
    const nivel = String(req.query.nivel || "").toUpperCase();
    const soAbertos = String(req.query.abertos || "") === "1";
    let list = filterByPatientScope(db.alertas || [], db, unit, { keepUnattributed: true });
    if (nivel) list = list.filter(a => String(a.nivel).toUpperCase() === nivel);
    if (soAbertos) list = list.filter(a => !a.resolvido);
    res.json(list.slice(0, 100).map(a => maskRecordCpf(a, permissions)));
});

app.post("/alertas/:id/resolver", requirePermission("alerts.resolve"), (req, res) => {
    const db = readDB();
    const unit = requireActiveUnit(req, res);
    if (!unit) return;
    const a = (db.alertas || []).find(x => Number(x.id) === Number(req.params.id));
    if (!a) return res.status(404).json({ erro: "Alerta não encontrado" });
    if (a.pacienteCpf) {
        const paciente = (db.pacientes || []).find(p => String(p.cpf) === String(a.pacienteCpf));
        if (!patientInScope(paciente, unit)) {
            audit(req, "alerta_acesso_negado", { alertaId: a.id, motivo: "fora_da_unidade_ativa" });
            return denyOutOfScope(res);
        }
    }
    a.resolvido = true;
    a.resolvidoPor = req.user.usuario;
    a.resolvidoEm = new Date().toISOString();
    writeDB(db);
    audit(req, "alerta_resolvido", { alertaId: a.id, regra: a.regra });
    res.json(a);
});

// ── Auditoria (trilha por API — sem DELETE) ──
app.get("/auditoria", requirePermission("audit.read"), (req, res) => {
    const db = readDB();
    res.json((db.auditoria || []).slice(-200).reverse());
});

// ── TV / chamada de guichê ──
// A tela pública recebe somente os campos necessários para exibição.
// Em produção, lê a fonte persistente para que a TV acompanhe chamadas
// mesmo quando o painel e a TV forem atendidos por instâncias diferentes.
app.get("/tv/chamada", async (req, res) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
    try {
        const db = ensureTVShape(await store.readAll());
        const publicCall = (call) => call ? ({
            id: call.id,
            paciente: call.paciente || call.pacienteNome || "",
            guiche: call.guiche || call.localType || "GUICHÊ 01",
            localType: call.localType || call.guiche || "GUICHÊ",
            localNumber: call.localNumber || call.guiche || "01",
            quando: call.quando || null
        }) : null;
        res.json({
            chamada: publicCall(db.tvChamada),
            historico: (db.tvHistorico || []).slice(0, 8).map(publicCall)
        });
    } catch (error) {
        console.error("[tv] Falha ao consultar chamadas:", error.message);
        res.status(503).json({ erro: "Tela de chamadas temporariamente indisponível." });
    }
});

app.post("/tv/chamar", requirePermission("queue.call"), async (req, res) => {
    try {
        const db = ensureTVShape(await store.readAll());
        const unit = requireActiveUnit(req, res);
        if (!unit) return;
        const pacienteCpf = String(req.body.pacienteCpf || "").trim();
        const paciente = (db.pacientes || []).find(p => String(p.cpf) === pacienteCpf);
        if (!paciente) return res.status(400).json({ erro: "Paciente não encontrado" });
        if (!patientInScope(paciente, unit)) {
            audit(req, "tv_chamada_acesso_negado", { pacienteId: paciente.id, motivo: "fora_da_unidade_ativa" });
            return denyOutOfScope(res);
        }

        const guiche = String(req.body.guiche || "GUICHÊ 01").trim().slice(0, 40) || "GUICHÊ 01";
        const chamada = {
            id: Date.now(),
            pacienteCpf: paciente.cpf,
            paciente: paciente.nome,
            guiche,
            localType: "GUICHÊ",
            localNumber: guiche,
            quando: new Date().toISOString(),
            chamadoPor: req.user.usuario
        };
        db.tvChamada = chamada;
        db.tvHistorico = [chamada, ...(db.tvHistorico || []).filter(item => Number(item.id) !== Number(chamada.id))].slice(0, 8);
        writeDB(db);

        // Só confirma a chamada depois que a persistência termina sem erro.
        if (!(await store.flush())) {
            return res.status(503).json({ erro: "Não foi possível salvar a chamada. Tente novamente." });
        }

        audit(req, "tv_chamada", { pacienteCpf: paciente.cpf, guiche });
        res.setHeader("Cache-Control", "no-store");
        res.status(201).json({ ok: true, chamada: { id: chamada.id, paciente: chamada.paciente, guiche: chamada.guiche, quando: chamada.quando } });
    } catch (error) {
        console.error("[tv] Falha ao registrar chamada:", error.message);
        res.status(503).json({ erro: "Não foi possível registrar a chamada agora." });
    }
});

app.post("/logout", async (req, res) => {
    const token = parseCookies(req.headers.cookie).sentinela_session;
    // apaga do cache e do PostgreSQL/arquivo — o logout vale em qualquer instância
    if (token) await sessions.delete(token);
    res.setHeader("Set-Cookie", "sentinela_session=; HttpOnly; SameSite=Strict; Max-Age=0; Path=/");
    res.json({ ok: true });
});

// ── Dashboard por cargo: centro de comando (muda conforme role) ──
// triagem → fila/espera/alertas · cardiologista → consultas/exames/prontuários
// farmacia → prescrições/estoque · direcao → indicadores/ocupação
app.get("/dashboard", requirePermission("dashboard.read"), async (req, res) => {
    const db = ensureTVShape(await store.readAll());
    const role = req.user.role || req.user.tipo;
    const hoje = new Date().toISOString().slice(0, 10);
    const consultasHoje = (db.consultas || []).filter(c => String(c.createdAt || "").slice(0, 10) === hoje).length;
    const alertasAbertos = (db.alertas || []).filter(a => !a.resolvido);
    const criticos = alertasAbertos.filter(a => a.nivel === "CRITICO").length;
    const altos = alertasAbertos.filter(a => a.nivel === "ALTO").length;
    const prescPendentes = (db.consultas || []).filter(c => c.medicacao && !c.dispensado).length;
    const estoqueCritico = (db.estoque || []).filter(e => Number(e.quantidade) <= Number(e.minimo)).length;
    const internados = (db.internacoes || []).filter(i => !i.altaEm).length;
    const leitos = (db.leitos || []);
    const leitosLivres = leitos.filter(l => l.status === "livre").length;
    const ocupacao = leitos.length ? Math.round(((leitos.length - leitosLivres) / leitos.length) * 100) : 0;
    const examesPendentes = (db.exames || []).filter(e => e.status === "pendente").length;
    // A fila e o contador de triagens abertas mostram somente o que o perfil
    // pode ver: triagem/enfermagem veem todas; o perfil médico vê apenas as
    // aguardando atendimento (a fila de /app/consultas); demais perfis
    // (ex.: admin técnico, sem acesso clínico) veem 0 — e não um contador
    // que contradiz a fila vazia.
    const canSeeTriage = permissionsFor(role).includes("triage.read");
    const canSeeConsultQueue = permissionsFor(role).includes("consultations.queue.read");
    const visibleTriages = canSeeTriage
        ? (db.triagens || [])
        : canSeeConsultQueue
            ? (db.triagens || []).filter(item => String(item.status || "").toLowerCase() === "aguardando_medico")
            : [];
    const fila = visibleTriages.slice(-5).reverse().map(t => ({ nome: t.pacienteNome, cpf: t.pacienteCpf, risco: t.risco, quando: t.createdAt }));
    const atividade = (db.auditoria || []).slice(-6).reverse();
    const porCondicao = {};
    (db.pacientes || []).forEach(paciente => {
        const perfil = paciente.perfil || {};
        ["hipertensao", "diabetes", "dislipidemia", "tabagismo", "sedentarismo", "obesidade", "infartoPrevio", "avcPrevio", "arritmias", "insuficienciaCardiaca", "doencaCoronariana"].forEach(condicao => {
            if (perfil[condicao]) {
                porCondicao[condicao] = (porCondicao[condicao] || 0) + 1;
            }
        });
    });
    // cards por perfil (hierarquia: crítico = vermelho raro; ação = amarelo; normal = neutro)
    const cards = {};
    if (["triagem", "enfermagem", "atendimento", "recepcao"].includes(role)) {
        cards.pacientes = (db.pacientes || []).length;
        cards.espera = (db.triagens || []).length;
        cards.alertas = alertasAbertos.length;
        cards.leitos = leitosLivres;
    } else if (["farmacia"].includes(role)) {
        cards.presc = prescPendentes;
        cards.estoque = estoqueCritico;
        cards.alertas = alertasAbertos.length;
        cards.pacientes = (db.pacientes || []).length;
    } else if (["direcao", "admin"].includes(role)) {
        cards.pacientes = (db.pacientes || []).length;
        cards.consultas = consultasHoje;
        cards.alertas = alertasAbertos.length;
        cards.leitos = leitosLivres;
        cards.exames = examesPendentes;
        cards.estoque = estoqueCritico;
    } else {
        // cardiologist / medico
        cards.consultas = consultasHoje;
        cards.espera = (db.triagens || []).length;
        cards.alertas = alertasAbertos.length;
        cards.exames = examesPendentes;
        cards.presc = prescPendentes;
        cards.leitos = leitosLivres;
    }
    audit(req, "dashboard", { role, backend: store.backend() });
    res.json({
        role, nome: req.user.nome || req.user.usuario, backend: store.backend(),
        cards, consultasHoje, triagensAbertas: visibleTriages.length,
        alertasAbertos: alertasAbertos.length, criticos, altos,
        prescPendentes, estoqueCritico, internados, leitosLivres, ocupacao, examesPendentes,
        proximos: fila, fila,
        alertas: alertasAbertos.slice(0, 5), atividade, porCondicao
    });
});

//medicações (legado)
app.get("/medicacoes", requirePermission("medications.read"), (req, res) => {
    const db = readDB();
    const unit = requireActiveUnit(req, res);
    if (!unit) return;
    res.json(filterByPatientScope(db.consultas || [], db, unit));
});

// ── EXAMES (solicitar / pendentes / resultados) ──
const TIPOS_EXAME = ["ECG", "Ecocardiograma", "Holter", "MAPA", "Teste ergométrico", "Cateterismo", "Angiografia", "Laboratorial"];

app.get("/exames/tipos", requirePermission("exams.read"), (req, res) => res.json(TIPOS_EXAME));

app.post("/exames", requirePermission("exams.write"), (req, res) => {
    const db = readDB();
    const unit = requireActiveUnit(req, res);
    if (!unit) return;
    const normalizeCpf = value => String(value || "").replace(/\D/g, "");
    const cpf = normalizeCpf(req.body.pacienteCpf);
    const paciente = db.pacientes.find(p => normalizeCpf(p.cpf) === cpf);
    if (!paciente) return res.status(400).json({ erro: "Paciente não encontrado" });
    if (!patientInScope(paciente, unit)) {
        audit(req, "exame_acesso_negado", { pacienteId: paciente.id, motivo: "fora_da_unidade_ativa" });
        return denyOutOfScope(res);
    }
    const tipo = String(req.body.tipo || "").trim();
    if (!TIPOS_EXAME.includes(tipo)) return res.status(400).json({ erro: "Tipo de exame inválido" });
    const exame = {
        id: Date.now(),
        pacienteCpf: paciente.cpf, pacienteNome: paciente.nome,
        tipo, observacao: String(req.body.observacao || "").slice(0, 500),
        status: "pendente", resultado: null,
        solicitadoPor: req.user.usuario, solicitadoEm: new Date().toISOString()
    };
    db.exames.push(exame);
    writeDB(db);
    audit(req, "exame_solicitado", { exameId: exame.id, tipo, pacienteCpf: cpf });
    res.json(exame);
});

app.get("/exames", requirePermission("exams.read"), (req, res) => {
    const db = readDB();
    const unit = requireActiveUnit(req, res);
    if (!unit) return;
    const { status, cpf } = req.query;
    let list = filterByPatientScope(db.exames || [], db, unit);
    if (status) list = list.filter(e => e.status === status);
    if (cpf) list = list.filter(e => String(e.pacienteCpf) === String(cpf));
    res.json(list.slice(-100).reverse());
});

app.post("/exames/:id/resultado", requirePermission("exams.results.write"), (req, res) => {
    const db = readDB();
    const unit = requireActiveUnit(req, res);
    if (!unit) return;
    const exame = (db.exames || []).find(e => Number(e.id) === Number(req.params.id));
    if (!exame) return res.status(404).json({ erro: "Exame não encontrado" });
    const paciente = (db.pacientes || []).find(p => String(p.cpf) === String(exame.pacienteCpf));
    if (!patientInScope(paciente, unit)) {
        audit(req, "exame_acesso_negado", { exameId: exame.id, motivo: "fora_da_unidade_ativa" });
        return denyOutOfScope(res);
    }
    exame.resultado = {
        texto: String(req.body.texto || "").slice(0, 2000),
        fracaoEjecao: req.body.fracaoEjecao ?? null,
        laudoEm: new Date().toISOString(), laudoPor: req.user.usuario
    };
    exame.status = "concluido";
    writeDB(db);
    audit(req, "exame_resultado", { exameId: exame.id, tipo: exame.tipo });
    res.json(exame);
});

// ── FARMÁCIA + ESTOQUE ──
app.get("/farmacia/prescricoes", requirePermission("prescriptions.read"), (req, res) => {
    const db = readDB();
    const unit = requireActiveUnit(req, res);
    if (!unit) return;
    const permissions = req.user?.permissions || [];
    const pendentes = filterByPatientScope(db.consultas || [], db, unit).filter(c => c.medicacao && !c.dispensado);
    res.json(pendentes.slice(-100).reverse().map(c => ({
        consultaId: c.id, pacienteCpf: maskRecordCpf(c, permissions).pacienteCpf, pacienteNome: c.pacienteNome,
        medicacao: c.medicacao, diagnostico: c.diagnostico,
        safety: c.safety || [], criadaEm: c.createdAt
    })));
});

app.post("/farmacia/dispensar", requirePermission("prescriptions.dispense"), (req, res) => {
    return res.status(400).json({
        erro: "Esta rota legada não aceita dispensação. Use a API versionada de prescrição e lote para validar, dispensar e registrar a baixa transacional.",
        codigo: "USE_VERSIONED_PRESCRIPTION_DISPENSING"
    });
});

app.get("/estoque", requirePermission("inventory.read"), (req, res) => {
    const db = readDB();
    const estoque = (db.estoque || [])
        .map(e => ({ ...e, categoria: e.categoria || "Outros", critico: Number(e.quantidade) <= Number(e.minimo) }))
        .sort((a, b) => {
            const categoria = (a.categoria || '').localeCompare(b.categoria || '');
            if (categoria !== 0) return categoria;
            return String(a.medicamento).localeCompare(String(b.medicamento));
        });

    res.json(estoque);
});

app.post("/estoque/entrada", requirePermission("inventory.write"), (req, res) => {
    const db = readDB();
    const { medicamento, qtd } = req.body || {};
    if (!medicamento || !(Number(qtd) > 0)) return res.status(400).json({ erro: "Medicamento e quantidade válidos são obrigatórios" });
    let item = (db.estoque || []).find(e => String(e.medicamento).toLowerCase() === String(medicamento).toLowerCase());
    if (!item) {
        item = { id: Date.now(), medicamento: String(medicamento).slice(0, 120), quantidade: 0, minimo: 10, updatedAt: new Date().toISOString() };
        db.estoque.push(item);
    }
    item.quantidade = Number(item.quantidade) + Number(qtd);
    item.updatedAt = new Date().toISOString();
    db.movimentacoes.unshift({ id: Date.now(), medicamento: item.medicamento, tipo: "entrada", qtd: Number(qtd), por: req.user.usuario, em: new Date().toISOString() });
    writeDB(db);
    audit(req, "estoque_entrada", { medicamento: item.medicamento, qtd });
    res.json(item);
});

app.get("/compras/sugestao", requirePermission("purchasing.read"), (req, res) => {
    const db = readDB();
    const criticos = (db.estoque || []).filter(e => Number(e.quantidade) <= Number(e.minimo));
    res.json({ itens: criticos.map(e => ({ medicamento: e.medicamento, atual: e.quantidade, minimo: e.minimo })), geradoEm: new Date().toISOString() });
});

// ── INTERNAÇÃO (leitos da ala cardiologia) ──
app.get("/leitos", requirePermission("beds.read"), (req, res) => {
    const db = readDB();
    res.json(db.leitos || []);
});

app.get("/internacoes", requirePermission("hospitalizations.read"), (req, res) => {
    const db = readDB();
    const unit = requireActiveUnit(req, res);
    if (!unit) return;
    const records = filterByPatientScope(Array.isArray(db.internacoes) ? db.internacoes : [], db, unit);
    res.json(records.slice(-200).reverse().map(item => ({
        id: item.id,
        pacienteNome: item.pacienteNome || "Paciente",
        leito: item.leito || null,
        ala: item.ala || null,
        entradaEm: item.entradaEm || null,
        medicoResponsavel: item.medicoResponsavel || null,
        motivo: item.motivo || null,
        status: item.altaEm ? "Encerrada" : "Em andamento"
    })));
});

app.post("/internacoes", requirePermission("hospitalizations.write"), (req, res) => {
    const db = readDB();
    const unit = requireActiveUnit(req, res);
    if (!unit) return;
    const normalizeCpf = value => String(value || "").replace(/\D/g, "");
    const cpf = normalizeCpf(req.body.pacienteCpf);
    const leitoId = String(req.body.leito || "").trim();
    const paciente = db.pacientes.find(p => normalizeCpf(p.cpf) === cpf);
    const leito = (db.leitos || []).find(l => String(l.id) === leitoId);
    if (!paciente) return res.status(400).json({ erro: "Paciente não encontrado" });
    if (!patientInScope(paciente, unit)) {
        audit(req, "internacao_acesso_negado", { pacienteId: paciente.id, motivo: "fora_da_unidade_ativa" });
        return denyOutOfScope(res);
    }
    if (!leito) return res.status(400).json({ erro: "Leito não encontrado" });
    if (leito.status !== "livre") return res.status(409).json({ erro: "Leito ocupado" });
    leito.status = "ocupado";
    leito.pacienteCpf = paciente.cpf;
    leito.pacienteNome = paciente.nome;
    leito.desde = new Date().toISOString();
    const internacao = {
        id: Date.now(), pacienteCpf: paciente.cpf, pacienteNome: paciente.nome,
        leito: leito.id, ala: leito.ala,
        motivo: String(req.body.motivo || "").slice(0, 500),
        medicoResponsavel: req.user.nome || req.user.usuario,
        entradaEm: new Date().toISOString(), altaEm: null
    };
    db.internacoes.push(internacao);
    paciente.status = "internado";
    paciente.updatedAt = new Date().toISOString();
    writeDB(db);
    audit(req, "internacao", { pacienteCpf: cpf, leito: leito.id });
    res.json({ internacao, leito });
});

// ── PERFIS / USUÁRIOS / PERMISSÕES / SETORES (Fase 2) ──
app.get("/usuarios", requirePermission("users.read"), (req, res) => {
    const db = readDB();
    res.json((db.usuarios || []).map(mapUserRecord));
});

app.get("/profissionais", requirePermission("professionals.read"), (req, res) => {
    const db = readDB();
    res.json((db.usuarios || []).map(mapUserRecord));
});

app.get("/roles", requirePermission("roles.read"), (req, res) => {
    const roles = Object.entries(ROLE_PERMISSIONS).map(([name, permissions]) => ({
        name: normalizeRole(name), permissions: permissions || []
    }));
    res.json(roles);
});

app.get("/permissoes", requirePermission("permissions.read"), (req, res) => {
    const permissions = Array.from(new Set(Object.values(ROLE_PERMISSIONS).flat())).sort();
    res.json(permissions);
});

app.get("/setores", requirePermission("units.read"), (req, res) => {
    const db = readDB();
    const setores = Array.from(new Set((db.usuarios || []).map(u => u.setor).filter(Boolean))).sort();
    res.json(setores);
});

app.post("/profissionais", requirePermission("professionals.write"), async (req, res) => {
    const db = readDB();
    const { usuario, nome, email, role, setor } = req.body || {};
    if (!usuario || !role) return res.status(400).json({ erro: "usuario e role são obrigatórios" });

    const requesterRole = normalizeRole(req.user.role || req.user.tipo || "");
    const normalizedRole = normalizeRole(role);
    if (!ROLE_PERMISSIONS[normalizedRole]) {
        return res.status(400).json({ erro: `role inválida: ${role}` });
    }
    if (requesterRole !== "admin" || normalizedRole === "admin") {
        return res.status(403).json({ erro: "Apenas o admin pode criar usuários e não é permitido criar um perfil acima do próprio." });
    }

    const usuarioNormalized = String(usuario).trim();
    const emailNormalized = email ? String(email).trim().toLowerCase() : null;

    if (db.usuarios.some(u => {
        const userUsuario = String(u.usuario || "").trim().toLowerCase();
        const userEmail = String(u.email || "").trim().toLowerCase();
        return userUsuario === usuarioNormalized.toLowerCase() || (emailNormalized && userEmail === emailNormalized);
    })) {
        return res.status(409).json({ erro: "Usuário ou e-mail já existe" });
    }

    const senhaTemporaria = crypto.randomBytes(18).toString("hex");
    const novo = {
        id: Date.now(),
        usuario: usuarioNormalized,
        nome: String(nome || usuario).trim(),
        email: emailNormalized,
        role: normalizedRole,
        tipo: normalizedRole,
        setor: setor ? String(setor).trim() : null,
        senha: hashPassword(senhaTemporaria),
        senhaTemporariaHash: hashPassword(senhaTemporaria),
        senhaTemporariaExpiraEm: Date.now() + (24 * 60 * 60 * 1000),
        permissions: permissionsFor(normalizedRole),
        mustChangePassword: true,
        ativo: true
    };
    db.usuarios.push(novo);
    writeDB(db);
    const persistido = await store.flush();
    if (!persistido) {
        db.usuarios = db.usuarios.filter(u => String(u.usuario || "").toLowerCase() !== usuarioNormalized.toLowerCase());
        return res.status(503).json({
            erro: "Não foi possível confirmar a gravação no banco de dados. O usuário não foi confirmado; verifique a conexão com o PostgreSQL e tente novamente."
        });
    }
    audit(req, "profissional_criado", { usuario: novo.usuario, role: novo.role, setor: novo.setor || null });
    res.status(201).json({ ok: true, usuario: novo.usuario, role: novo.role, setor: novo.setor || null, primeiroAcesso: true, senhaTemporaria });
});

app.delete("/profissionais/:usuario", requirePermission("professionals.write"), async (req, res) => {
    const alvo = String(req.params.usuario || "").trim();
    if (!alvo) return res.status(400).json({ erro: "Usuário inválido." });

    const db = readDB();
    const usuarioAlvo = (db.usuarios || []).find(u =>
        String(u.usuario || "").toLowerCase() === alvo.toLowerCase()
    );
    if (!usuarioAlvo) return res.status(404).json({ erro: "Usuário não encontrado." });

    const roleAlvo = normalizeRole(usuarioAlvo.role || usuarioAlvo.tipo);
    if (roleAlvo === "admin") {
        return res.status(403).json({ erro: "Contas de administrador não podem ser excluídas por esta tela." });
    }
    if (String(req.user.usuario || "").toLowerCase() === String(usuarioAlvo.usuario || "").toLowerCase()) {
        return res.status(403).json({ erro: "Não é permitido excluir a própria conta." });
    }

    try {
        const removido = await store.deleteUser(usuarioAlvo.usuario);
        if (!removido) return res.status(409).json({ erro: "Não foi possível excluir este usuário." });
        audit(req, "profissional_excluido", { usuario: usuarioAlvo.usuario, role: roleAlvo });
        const persisted = await store.flush();
        if (!persisted) {
            return res.status(503).json({ erro: "A exclusão não pôde ser confirmada no banco. Verifique a conexão e consulte a lista antes de repetir." });
        }
        return res.json({ ok: true, usuario: usuarioAlvo.usuario });
    } catch (error) {
        console.error("[users] Falha ao excluir usuário:", error.message);
        return res.status(503).json({ erro: "Falha ao excluir usuário no banco de dados." });
    }
});

// ── RELATÓRIOS (direção) ──
app.get("/relatorios", requirePermission("reports.read"), (req, res) => {
    const db = readDB();
    const { de, ate } = req.query;
    const inRange = (iso) => {
        if (!de && !ate) return true;
        const d = String(iso || "").slice(0, 10);
        return (!de || d >= String(de)) && (!ate || d <= String(ate));
    };
    const alertas = (db.alertas || []).filter(a => inRange(a.quando));
    const porCondicao = {};
    (db.pacientes || []).forEach(p => {
        const perfil = p.perfil || {};
        ["hipertensao", "diabetes", "arritmias", "insuficienciaCardiaca", "doencaCoronariana", "infartoPrevio"].forEach(k => {
            if (perfil[k]) porCondicao[k] = (porCondicao[k] || 0) + 1;
        });
    });
    res.json({
        periodo: { de: de || null, ate: ate || null },
        atendimentos: (db.triagens || []).filter(t => inRange(t.createdAt)).length,
        pacientes: (db.pacientes || []).length,
        internacoes: (db.internacoes || []).filter(i => inRange(i.entradaEm)).length,
        ocupacao: (db.leitos || []).length ? Math.round(((db.leitos || []).filter(l => l.status !== "livre").length / (db.leitos || []).length) * 100) : 0,
        alertas: alertas.length,
        alertasResolvidos: alertas.filter(a => a.resolvido).length,
        porCondicao
    });
});

// ── Regras do Safety Engine (configuráveis) ──
app.get("/safety/regras", requirePermission("safety.configure"), (req, res) => {
    const db = readDB();
    res.json(db.safetyRules || { alergia: true, altoRisco: true, duplicidade: true, dadosIncompletos: true, sinalCritico: true });
});

app.put("/safety/regras", requirePermission("safety.configure"), (req, res) => {
    const db = readDB();
    db.safetyRules = { ...(db.safetyRules || {}), ...(req.body || {}) };
    writeDB(db);
    audit(req, "safety_regras_atualizadas", req.body || {});
    res.json(db.safetyRules);
});

app.get("/health", async (req, res) => {
    if (store.backend() !== "postgres") {
        return res.status(503).json({ status: "degraded", app: "alive", database: "local-json" });
    }
    try {
        const writesHealthy = await store.flush();
        if (!writesHealthy) {
            return res.status(503).json({
                status: "degraded",
                app: "alive",
                database: "write_failed",
                message: "A última sincronização de dados falhou; verifique os logs do serviço."
            });
        }
        await getPool().query("SELECT 1");
        return res.status(200).json({ status: "ok", app: "alive", database: "connected" });
    } catch (_) {
        return res.status(503).json({ status: "degraded", app: "alive", database: "unavailable" });
    }
});

app.get("/api/v1/audit/integrity", requirePermission("audit.read"), async (req, res) => {
    if (!usingPostgres()) {
        return res.status(503).json({
            erro: "Verificação de integridade disponível somente com PostgreSQL.",
            codigo: "AUDIT_INTEGRITY_UNAVAILABLE"
        });
    }
    try {
        const { verifyAuditChain } = require("./src/services/transactionalAudit");
        const result = await verifyAuditChain(getPool());
        return res.status(result.valid ? 200 : 409).json({
            code: result.valid ? "AUDIT_CHAIN_VALID" : "AUDIT_CHAIN_BROKEN",
            valid: result.valid,
            count: result.count,
            brokenAt: result.brokenAt
        });
    } catch (_) {
        return res.status(503).json({
            erro: "Não foi possível verificar a trilha de auditoria.",
            codigo: "AUDIT_INTEGRITY_UNAVAILABLE"
        });
    }
});

// API clínica versionada: schemas específicos, escopo por unidade e trilha de auditoria append-only.
app.use(require("./src/routes/clinicalPlatform").createClinicalPlatformRouter({
    requirePermission,
    getPool,
    usingPostgres
}));

// Diretório institucional: vínculo explícito de usuários, seleção da unidade ativa
// e administração de unidades sem conceder acesso clínico implícito.
app.use(require("./src/routes/units").createUnitRouter({
    requireAuth,
    requirePermission,
    getPool,
    usingPostgres,
    sessions
}));

// Módulos sem API própria não recebem CRUD genérico. A interface deve usar
// somente endpoints versionados e validados; rotas legadas não são montadas.

app.use((req, res) => {
    res.status(404).json({ erro: "Rota não encontrada", caminho: req.path, metodo: req.method });
});

// Handler global: converte falhas de rotas/middleware em JSON seguro.
app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err instanceof multer.MulterError) {
        const tooLarge = err.code === "LIMIT_FILE_SIZE";
        return res.status(400).json({
            erro: tooLarge ? "A imagem excede o limite de 5 MB." : "Não foi possível processar o arquivo enviado.",
            codigo: tooLarge ? "UPLOAD_TOO_LARGE" : "UPLOAD_INVALID"
        });
    }
    if (typeof err?.message === "string" && err.message.startsWith("Arquivo inválido:")) {
        return res.status(400).json({ erro: err.message, codigo: "UPLOAD_INVALID" });
    }
    const status = Number(err?.statusCode || err?.status || 500);
    const safeStatus = [400, 504].includes(status) ? status : 500;
    console.error("[http-error]", { method: req.method, path: req.path, status: safeStatus, message: err?.message || "unknown" });
    return res.status(safeStatus).json({
        erro: safeStatus === 504 ? "Serviço externo excedeu o tempo limite." : safeStatus === 400 ? "Requisição inválida." : "Erro interno do servidor.",
        codigo: err?.code || (safeStatus === 504 ? "UPSTREAM_TIMEOUT" : safeStatus === 400 ? "BAD_REQUEST" : "INTERNAL_ERROR")
    });
});

function validateEnvironment() {
    const missing = [];
    if (process.env.NODE_ENV === "production" && !String(process.env.DATABASE_URL || "").trim()) {
        missing.push("DATABASE_URL");
    }
    if (missing.length) throw new Error(`Variáveis de ambiente críticas ausentes: ${missing.join(", ")}`);
}

function startServer() {
    try {
        validateEnvironment();
    } catch (error) {
        console.error("[boot] environment validation failed:", error.message);
        process.exit(1);
        return;
    }
    if (!process.env.GEMINI_API_KEY) {
        console.warn("Gemini API key não configurada. Configure GEMINI_API_KEY no ambiente. A integração de IA usará apenas o resumo local.");
    }

    const PORT = process.env.PORT || 3000;
    hydrate()
        .then(() => {
            const server = app.listen(PORT, () => {
                console.log(`Porta ${PORT} · storage=${store.backend()}`);
            });
            server.keepAliveTimeout = 65000;
            server.headersTimeout = 66000;

            let shuttingDown = false;
            const gracefulShutdown = (reason, error) => {
                if (shuttingDown) return;
                shuttingDown = true;
                console.error(`[process] ${reason}; shutdown gracioso iniciado`, error?.message || "");
                server.close(() => process.exit(error ? 1 : 0));
                setTimeout(() => process.exit(1), 10000).unref();
            };
            process.on("unhandledRejection", (reason) => gracefulShutdown("unhandledRejection", reason instanceof Error ? reason : new Error(String(reason))));
            process.on("uncaughtException", (error) => gracefulShutdown("uncaughtException", error));
            process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
            process.on("SIGINT", () => gracefulShutdown("SIGINT"));
        })
        .catch((err) => {
            console.error("Falha ao preparar o armazenamento:", err.message);
            process.exit(1);
        });
}

if (require.main === module) {
    startServer();
}

module.exports = {
    app,
    hashPassword,
    passwordMatches,
    hashToken,
    verifyTokenHash,
    normalizeRole,
    parseCookies,
    startServer
};

