'use strict';
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
if (fs.existsSync(path.join(__dirname, '.env'))) process.loadEnvFile(path.join(__dirname, '.env'));

const express = require('express');
const cookieParser = require('cookie-parser');
const multer = require('multer');

const { db, getConfig, setConfig } = require('./src/db');
const A = require('./src/auth');
const V = require('./src/vendas');
const W = require('./src/webhook');
const { lerPlanilha } = require('./src/parser');
const { relatorioExcel } = require('./src/relatorio');
const X = require('./src/externo');

const app = express();
const PORTA = Number(process.env.PORT) || 3000;
app.disable('x-powered-by');
app.set('trust proxy', process.env.TRUST_PROXY === '1');
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin' });
  next();
});
// Proteção CSRF: toda chamada que altera dados precisa do cabeçalho enviado pelo próprio app.
app.use('/api', (req, res, next) => {
  if (req.method !== 'GET' && req.get('X-Requested-With') !== 'cristais') return res.status(403).json({ erro: 'Requisição recusada.' });
  next();
});
app.use(A.carregaUsuario);

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
const ok = (res, dados = {}) => res.json({ ok: true, ...dados });
const erro = (res, msg, status = 400) => res.status(status).json({ erro: msg });
const rota = fn => async (req, res) => {
  try { await fn(req, res); } catch (e) { console.warn(`[${req.method} ${req.path}] ${e.message}`); erro(res, e.message || 'Erro interno.', e.status || 400); }
};

// ============ AUTENTICAÇÃO ============
app.post('/api/auth/login', rota((req, res) => {
  const usuario = String(req.body.usuario || '').trim();
  const senha = String(req.body.senha || '');
  const chave = `${req.ip}|${usuario.toLowerCase()}`;
  if (A.bloqueado(chave)) return erro(res, 'Muitas tentativas. Aguarde 15 minutos e tente novamente.', 429);
  const u = db.prepare('SELECT * FROM usuarios WHERE usuario = ?').get(usuario);
  if (!u || !u.ativo || !A.confereSenha(senha, u.senha_hash)) {
    A.registraFalha(chave);
    return erro(res, 'Usuário ou senha inválidos.', 401);
  }
  A.falhas.delete(chave);
  db.prepare("UPDATE usuarios SET ultimo_acesso = datetime('now','localtime') WHERE id = ?").run(u.id);
  A.criaSessao(res, u.id);
  ok(res, { trocarSenha: !!u.trocar_senha });
}));

app.post('/api/auth/cadastro', rota((req, res) => {
  const usuario = String(req.body.usuario || '').trim();
  const { senha, confirmacao } = req.body;
  const e = A.validaUsuario(usuario) || A.validaSenha(senha);
  if (e) return erro(res, e);
  if (senha !== confirmacao) return erro(res, 'A confirmação não confere com a senha.');
  if (db.prepare('SELECT 1 FROM usuarios WHERE usuario = ?').get(usuario)) return erro(res, 'Este usuário já existe. Escolha outro.');
  // Todo autocadastro entra como "usuario" — qualquer campo "nivel" enviado é ignorado.
  db.prepare("INSERT INTO usuarios (usuario, senha_hash, nivel) VALUES (?, ?, 'usuario')").run(usuario, A.hashSenha(senha));
  ok(res, { mensagem: 'Cadastro criado. Entre com seu usuário e senha.' });
}));

app.post('/api/auth/logout', (req, res) => { A.encerraSessao(req, res); ok(res); });

app.get('/api/auth/eu', (req, res) => {
  if (!req.usuario) return erro(res, 'Não autenticado.', 401);
  const u = req.usuario;
  ok(res, { usuario: { id: u.id, usuario: u.usuario, nivel: u.nivel, nomeNivel: A.NOME_NIVEL[u.nivel], trocarSenha: !!u.trocar_senha, vendedor: u.vendedor } });
});

app.post('/api/auth/senha', rota((req, res) => {
  if (!req.usuario) return erro(res, 'Não autenticado.', 401);
  const { atual, nova, confirmacao } = req.body;
  const u = db.prepare('SELECT senha_hash FROM usuarios WHERE id = ?').get(req.usuario.id);
  if (!A.confereSenha(String(atual || ''), u.senha_hash)) return erro(res, 'Senha atual incorreta.');
  const e = A.validaSenha(nova);
  if (e) return erro(res, e);
  if (nova !== confirmacao) return erro(res, 'A confirmação não confere com a nova senha.');
  if (nova === atual) return erro(res, 'A nova senha deve ser diferente da atual.');
  db.prepare('UPDATE usuarios SET senha_hash = ?, trocar_senha = 0 WHERE id = ?').run(A.hashSenha(nova), req.usuario.id);
  ok(res, { mensagem: 'Senha alterada.' });
}));

/** A própria pessoa define a senha do acesso externo (GitHub), confirmando a senha do sistema. */
app.post('/api/auth/senha-externa', A.exige('usuario'), rota(async (req, res) => {
  const u = db.prepare('SELECT senha_hash FROM usuarios WHERE id = ?').get(req.usuario.id);
  if (!A.confereSenha(String(req.body.atual || ''), u.senha_hash)) return erro(res, 'Senha do sistema incorreta.');
  await X.defineSenha(req.usuario.id, req.body.nova, req.body.confirmacao, req.usuario.id);
  ok(res, { mensagem: 'Senha externa definida. Ela passa a valer na próxima publicação do dados.json.' });
}));

// ============ PAINEL ADMIN (somente admin) ============
const admin = A.exige('admin');
const contaAdminsAtivos = () => db.prepare("SELECT COUNT(*) n FROM usuarios WHERE nivel = 'admin' AND ativo = 1").get().n;

app.get('/api/admin/usuarios', admin, (req, res) => {
  ok(res, {
    usuarios: db.prepare('SELECT id, usuario, nivel, ativo, trocar_senha, vendedor, criado_em, ultimo_acesso FROM usuarios ORDER BY usuario').all(),
    vendedores: db.prepare('SELECT DISTINCT vendedor FROM vendas ORDER BY vendedor').all().map(r => r.vendedor),
  });
});

app.patch('/api/admin/usuarios/:id', admin, rota((req, res) => {
  const id = Number(req.params.id);
  const alvo = db.prepare('SELECT * FROM usuarios WHERE id = ?').get(id);
  if (!alvo) return erro(res, 'Usuário não encontrado.', 404);
  const { nivel, ativo, vendedor } = req.body;
  const ultimoAdmin = alvo.nivel === 'admin' && alvo.ativo && contaAdminsAtivos() <= 1;
  if (nivel !== undefined && nivel !== alvo.nivel) {
    if (!A.NIVEIS.includes(nivel)) return erro(res, 'Nível inválido.');
    if (ultimoAdmin) return erro(res, 'Não é possível rebaixar o último administrador.');
    db.prepare('UPDATE usuarios SET nivel = ? WHERE id = ?').run(nivel, id);
    A.logAdmin(req.usuario.id, id, 'nivel', `${alvo.nivel} → ${nivel}`);
  }
  if (ativo !== undefined && !!ativo !== !!alvo.ativo) {
    if (!ativo && ultimoAdmin) return erro(res, 'Não é possível desativar o último administrador.');
    db.prepare('UPDATE usuarios SET ativo = ? WHERE id = ?').run(ativo ? 1 : 0, id);
    if (!ativo) db.prepare('DELETE FROM sessoes WHERE usuario_id = ?').run(id);
    A.logAdmin(req.usuario.id, id, ativo ? 'ativar' : 'desativar', null);
  }
  if (vendedor !== undefined && (vendedor || null) !== alvo.vendedor) {
    db.prepare('UPDATE usuarios SET vendedor = ? WHERE id = ?').run(vendedor || null, id);
    A.logAdmin(req.usuario.id, id, 'vendedor', vendedor || '(nenhum)');
  }
  ok(res);
}));

app.post('/api/admin/usuarios/:id/senha', admin, rota((req, res) => {
  const id = Number(req.params.id);
  if (!db.prepare('SELECT 1 FROM usuarios WHERE id = ?').get(id)) return erro(res, 'Usuário não encontrado.', 404);
  const e = A.validaSenha(req.body.senha);
  if (e) return erro(res, e);
  const trocar = req.body.trocar ? 1 : 0;
  db.prepare('UPDATE usuarios SET senha_hash = ?, trocar_senha = ? WHERE id = ?').run(A.hashSenha(req.body.senha), trocar, id);
  db.prepare('DELETE FROM sessoes WHERE usuario_id = ?').run(id);
  A.logAdmin(req.usuario.id, id, 'redefinir_senha', trocar ? 'trocar no próximo login' : null);
  ok(res);
}));

app.get('/api/admin/log', admin, (req, res) => {
  ok(res, {
    log: db.prepare(`SELECT l.criado_em, l.acao, l.detalhe, a.usuario AS admin, t.usuario AS alvo
                     FROM log_admin l LEFT JOIN usuarios a ON a.id = l.admin_id LEFT JOIN usuarios t ON t.id = l.alvo_id
                     ORDER BY l.id DESC LIMIT 200`).all(),
  });
});

// ============ PUBLICAÇÃO EXTERNA / GITHUB (somente admin) ============
app.get('/api/admin/externo', admin, (req, res) => ok(res, { usuarios: X.lista(), pasta: X.pastaSaida() }));
app.post('/api/admin/externo/gerar', admin, rota((req, res) => {
  const r = X.gera();
  A.logAdmin(req.usuario.id, null, 'externo_gerar', `${r.acessos} acesso(s)`);
  ok(res, r);
}));
app.post('/api/admin/externo/:id', admin, rota(async (req, res) => ok(res, await X.defineSenha(Number(req.params.id), req.body.senha, req.body.confirmacao, req.usuario.id))));
app.delete('/api/admin/externo/:id', admin, rota((req, res) => { X.revoga(Number(req.params.id), req.usuario.id); ok(res); }));
app.get('/api/admin/externo/arquivo/:nome', admin, rota((req, res) => {
  const nome = req.params.nome;
  if (!['dados.json', 'index.html'].includes(nome)) return erro(res, 'Arquivo não encontrado.', 404);
  res.set('Cache-Control', 'no-store');
  res.attachment(nome).send(nome === 'dados.json' ? JSON.stringify(X.montaDados()) : X.montaPagina());
}));

// ============ DADOS DO DASHBOARD ============
/** Usuário comum só enxerga as vendas do vendedor vinculado a ele. */
function filtroVendedor(req) {
  if (A.temNivel(req.usuario, 'lider')) return null;
  return req.usuario.vendedor || '__sem_vinculo__';
}

app.get('/api/dashboard', A.exige('usuario'), rota((req, res) => {
  const mes = V.reMes.test(req.query.mes || '') ? req.query.mes : W.hojeLocal().slice(0, 7);
  const restrito = filtroVendedor(req);
  const vendas = V.vendasDoMes(mes, restrito);
  const importados = db.prepare(`SELECT i.data, i.origem, i.arquivo, i.linhas, i.total, i.criado_em, u.usuario
                                  FROM importacoes i LEFT JOIN usuarios u ON u.id = i.usuario_id
                                  WHERE substr(i.data,1,7) = ? ORDER BY i.data`).all(mes);
  const mesesComDados = db.prepare('SELECT DISTINCT substr(data,1,7) m FROM importacoes ORDER BY m DESC').all().map(r => r.m);
  ok(res, {
    mes,
    diasNoMes: V.diasNoMes(mes),
    vendas,
    metas: V.metasVisiveis(mes, restrito),
    importados: restrito ? importados.map(i => ({ data: i.data })) : importados,
    mesesComDados,
    restrito: restrito ? { vendedor: req.usuario.vendedor } : null,
    baseMeta: getConfig('meta_base_calculo', 'comissionado'),
  });
}));

app.get('/api/relatorio.xlsx', A.exige('usuario'), rota(async (req, res) => {
  const mes = V.reMes.test(req.query.mes || '') ? req.query.mes : W.hojeLocal().slice(0, 7);
  const tipo = ['todos', 'comissionado', 'nao'].includes(req.query.tipo) ? req.query.tipo : getConfig('meta_base_calculo', 'comissionado');
  const buf = await relatorioExcel({ mes, tipo, vendedor: filtroVendedor(req), usuario: req.usuario.usuario });
  res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.set('Content-Disposition', `attachment; filename="acompanhamento-${mes}.xlsx"`);
  res.send(buf);
}));

// ============ IMPORTAÇÃO (líder ou acima) ============
const analises = new Map(); // id -> { linhas, arquivo, expira }
app.post('/api/importar/analisar', A.exige('lider'), upload.single('arquivo'), rota(async (req, res) => {
  if (!req.file) return erro(res, 'Selecione o arquivo da planilha (.xlsx).');
  if (!/\.xlsx$/i.test(req.file.originalname)) return erro(res, 'Envie o arquivo no formato .xlsx (Excel).');
  let r;
  try { r = await lerPlanilha(req.file.buffer); } catch (e) { return erro(res, 'Não foi possível ler a planilha: ' + e.message); }
  const id = crypto.randomUUID();
  for (const [k, v] of analises) if (v.expira < Date.now()) analises.delete(k);
  analises.set(id, { linhas: r.linhas, arquivo: req.file.originalname, expira: Date.now() + 30 * 60 * 1000, usuario: req.usuario.id });
  ok(res, { id, linhas: r.linhas, avisos: r.avisos, impressao: r.impressao, arquivo: req.file.originalname });
}));

app.post('/api/importar/confirmar', A.exige('lider'), rota((req, res) => {
  const { id, data, substituir } = req.body;
  const a = analises.get(id);
  if (!a || a.usuario !== req.usuario.id) return erro(res, 'Análise expirada. Envie o arquivo novamente.');
  if (!V.dataValida(data)) return erro(res, 'Informe o dia a que as vendas se referem.');
  const existente = V.diaJaImportado(data);
  if (existente && !substituir) return res.status(409).json({ erro: 'Já existem dados para este dia.', existente });
  const r = V.gravaDia({ data, linhas: a.linhas, origem: 'planilha', arquivo: a.arquivo, usuarioId: req.usuario.id });
  analises.delete(id);
  ok(res, r);
}));

app.delete('/api/importacoes/:data', A.exige('gerente'), rota((req, res) => {
  if (!V.dataValida(req.params.data)) return erro(res, 'Data inválida.');
  db.prepare('DELETE FROM vendas WHERE data = ?').run(req.params.data);
  db.prepare('DELETE FROM importacoes WHERE data = ?').run(req.params.data);
  ok(res);
}));

// ============ METAS (gerente ou acima) ============
app.get('/api/metas', A.exige('gerente'), rota((req, res) => {
  const mes = req.query.mes;
  if (!V.reMes.test(mes || '')) return erro(res, 'Mês inválido.');
  const setores = db.prepare('SELECT DISTINCT setor FROM vendas ORDER BY setor').all().map(r => r.setor);
  const secoes = db.prepare('SELECT DISTINCT secao FROM vendas ORDER BY secao').all().map(r => r.secao);
  ok(res, { metas: V.metasDoMes(mes), diasNoMes: V.diasNoMes(mes), setores, secoes, vendedores: V.listaVendedores(mes) });
}));
app.put('/api/metas', A.exige('gerente'), rota((req, res) => {
  V.salvaMetas({ ...req.body, usuarioId: req.usuario.id });
  ok(res);
}));
app.put('/api/metas/vendedores', A.exige('gerente'), rota((req, res) => {
  ok(res, V.salvaMetasVendedores({ mes: req.body.mes, itens: req.body.itens, usuarioId: req.usuario.id }));
}));
app.delete('/api/metas', A.exige('gerente'), rota((req, res) => {
  V.excluiMetas(String(req.body.mes), String(req.body.escopo));
  ok(res);
}));

// ============ CONFIGURAÇÕES / WEBHOOK (gerente ou acima) ============
app.get('/api/config', A.exige('gerente'), (req, res) => {
  const c = W.configWebhook();
  ok(res, { webhook: { ...c, token: undefined, temToken: !!c.token }, metaBase: getConfig('meta_base_calculo', 'comissionado') });
});
app.put('/api/config', A.exige('gerente'), rota((req, res) => {
  const { webhook = {}, metaBase } = req.body;
  if (metaBase) {
    if (!['comissionado', 'todos'].includes(metaBase)) return erro(res, 'Base de cálculo inválida.');
    setConfig('meta_base_calculo', metaBase);
  }
  if (webhook.url !== undefined) {
    if (webhook.url) { try { const u = new URL(webhook.url); if (!/^https?:$/.test(u.protocol)) throw 0; } catch { return erro(res, 'Endereço do webhook inválido.'); } }
    setConfig('webhook_url', webhook.url.trim());
  }
  if (webhook.metodo) setConfig('webhook_metodo', webhook.metodo === 'POST' ? 'POST' : 'GET');
  if (webhook.param !== undefined) setConfig('webhook_param', String(webhook.param).trim() || 'data');
  if (webhook.header !== undefined) setConfig('webhook_header', String(webhook.header).trim() || 'Authorization');
  if (webhook.token !== undefined && webhook.token !== null) setConfig('webhook_token', String(webhook.token)); // vazio = remover
  if (webhook.intervalo !== undefined) setConfig('webhook_intervalo', Math.max(0, parseInt(webhook.intervalo, 10) || 0));
  if (webhook.dia) setConfig('webhook_dia', webhook.dia === 'ontem' ? 'ontem' : 'hoje');
  W.agenda();
  ok(res);
}));
app.post('/api/webhook/testar', A.exige('gerente'), rota(async (req, res) => {
  const data = V.dataValida(req.body.data) ? req.body.data : W.hojeLocal();
  ok(res, await W.sincroniza(data, { gravar: false }));
}));
app.post('/api/webhook/sincronizar', A.exige('lider'), rota(async (req, res) => {
  const { inicio, fim } = req.body;
  if (!V.dataValida(inicio)) return erro(res, 'Data inicial inválida.');
  const f = V.dataValida(fim) ? fim : inicio;
  const dias = [];
  for (let d = new Date(inicio + 'T12:00:00'); d <= new Date(f + 'T12:00:00'); d.setDate(d.getDate() + 1)) dias.push(d.toISOString().slice(0, 10));
  if (dias.length > 62) return erro(res, 'Período máximo de 62 dias por vez.');
  const resumo = [];
  for (const d of dias) {
    try { resumo.push(...(await W.sincroniza(d, { usuarioId: req.usuario.id })).resumo); }
    catch (e) { resumo.push({ data: d, erro: e.message }); }
  }
  ok(res, { resumo });
}));

// ============ ARQUIVOS ESTÁTICOS ============
app.get('/vendor/chart.js', (req, res) => res.sendFile(path.join(__dirname, 'node_modules', 'chart.js', 'dist', 'chart.umd.js')));
app.use(express.static(path.join(__dirname, 'public'), { index: false }));
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.use('/api', (req, res) => erro(res, 'Rota não encontrada.', 404));

A.bootstrapAdmin();
W.agenda();
// limpeza de sessões antigas
setInterval(() => db.prepare('DELETE FROM sessoes WHERE ultimo_uso < ?').run(Date.now() - 8 * 3600 * 1000), 3600 * 1000).unref();

app.listen(PORTA, () => console.log(`Dashboard Cristais Gramado em http://localhost:${PORTA}`));
