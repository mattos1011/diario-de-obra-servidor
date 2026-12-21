/*
 * Diário de Obra — servidor (Cloudflare Pages, "modo avançado")
 *
 * Este arquivo fica na RAIZ da pasta do site. Dá para publicar do jeito de
 * sempre, arrastando a pasta no painel do Cloudflare Pages: esse método aceita
 * o _worker.js (só não aceita a pasta functions/). Quem acessa o site não
 * consegue ver este arquivo.
 *
 * No projeto do Pages, em Configurações (Settings), precisa ter:
 *   1. Binding de banco D1 com o nome de variável  DB
 *   2. Variável do tipo Secret (Criptografar) chamada  PAINEL_SENHA
 * Depois de mexer nessas configurações, publique de novo (arraste a pasta
 * outra vez): elas só valem a partir da publicação seguinte.
 *
 * As tabelas do banco (rdo_registros, rdo_fotos e rdo_tentativas_login) são
 * criadas sozinhas no primeiro acesso. Não precisa rodar nenhum SQL no painel.
 * Se o banco já tiver tabelas de uma tentativa antiga (ex.: "registros"),
 * elas não são usadas nem apagadas.
 *
 * Endereços:
 *   GET    /api/status              diz se o banco e a senha estão configurados
 *   POST   /api/registros           o aplicativo envia um registro (com fotos)
 *   POST   /api/login               o painel entra com a senha e recebe um token
 *   GET    /api/registros           lista os registros (precisa do token)
 *   GET    /api/registros/:id       um registro com as fotos (precisa do token)
 *   DELETE /api/registros/:id       exclui um registro (precisa do token)
 *   GET    /api/uso                 quantidade de registros e espaço usado (token)
 */

const VALIDADE_TOKEN_MS = 7 * 24 * 60 * 60 * 1000; // o painel fica logado por 7 dias
const MAX_FOTOS = 20;
const MAX_TAMANHO_FOTO = 1900000;   // uma linha do D1 aceita até 2 MB
const MAX_TAMANHO_DADOS = 1500000;
const MAX_CORPO = 40 * 1024 * 1024;
const TENTATIVAS_LOGIN = 10;        // erros de senha permitidos...
const JANELA_LOGIN_MS = 15 * 60 * 1000; // ...a cada 15 minutos, por endereço

const CAMPOS_FOTO = ['dataUrl', 'src', 'dados', 'conteudo', 'imagem', 'url', 'base64'];

let esquemaPronto = false;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== '/api' && !url.pathname.startsWith('/api/')) {
      return env.ASSETS.fetch(request);
    }
    try {
      return await api(request, env, url);
    } catch (e) {
      return json({ erro: 'Erro no servidor: ' + ((e && e.message) || String(e)) }, 500);
    }
  },
};

async function api(request, env, url) {
  const partes = url.pathname.replace(/\/+$/, '').split('/').slice(2); // tira "", "api"
  const metodo = request.method.toUpperCase();
  const [recurso, idBruto] = partes;
  const id = idBruto ? decodeURIComponent(idBruto) : null;

  if (recurso === 'status' && metodo === 'GET') return status(env);

  if (!env.DB) {
    return json({ erro: 'O banco D1 não está ligado ao site. No Cloudflare, abra o projeto, vá em Configurações > Bindings, adicione um banco D1 com o nome DB e publique de novo.' }, 503);
  }
  await garantirEsquema(env.DB);

  if (recurso === 'login' && metodo === 'POST') return login(request, env);
  if (recurso === 'registros' && !id && metodo === 'POST') return salvarRegistro(request, env);

  // Daqui para baixo, só o painel (com token).
  if (recurso === 'registros' || recurso === 'uso') {
    const erro = await exigirToken(request, env);
    if (erro) return erro;
    if (recurso === 'uso' && metodo === 'GET') return uso(env);
    if (!id && metodo === 'GET') return listarRegistros(env, url);
    if (id && metodo === 'GET') return obterRegistro(env, id);
    if (id && metodo === 'DELETE') return excluirRegistro(env, id);
  }

  return json({ erro: 'Endereço não encontrado.' }, 404);
}

/* ---------------------------------------------------------------- banco */

async function garantirEsquema(db) {
  if (esquemaPronto) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS rdo_registros (
      id            TEXT PRIMARY KEY,
      data          TEXT,
      empresa       TEXT,
      engenheiro    TEXT,
      dados         TEXT NOT NULL,
      qtd_fotos     INTEGER NOT NULL DEFAULT 0,
      lote_fotos    TEXT,
      recebido_em   TEXT NOT NULL,
      atualizado_em TEXT NOT NULL
    )`),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_rdo_registros_data ON rdo_registros (data)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_rdo_registros_empresa ON rdo_registros (empresa)'),
    db.prepare(`CREATE TABLE IF NOT EXISTS rdo_fotos (
      id          TEXT PRIMARY KEY,
      registro_id TEXT NOT NULL,
      lote        TEXT NOT NULL,
      ordem       INTEGER NOT NULL,
      campo       TEXT,
      meta        TEXT,
      conteudo    TEXT NOT NULL
    )`),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_rdo_fotos_registro ON rdo_fotos (registro_id, lote)'),
    db.prepare('CREATE TABLE IF NOT EXISTS rdo_tentativas_login (ip TEXT NOT NULL, em INTEGER NOT NULL)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_rdo_tentativas ON rdo_tentativas_login (ip, em)'),
  ]);
  esquemaPronto = true;
}

/* --------------------------------------------------------------- status */

async function status(env) {
  const r = {
    ok: true,
    banco: false,
    senhaConfigurada: Boolean(senhaPainel(env)),
  };
  if (env.DB) {
    try {
      await garantirEsquema(env.DB);
      await env.DB.prepare('SELECT 1').first();
      r.banco = true;
    } catch (e) {
      r.erroBanco = (e && e.message) || String(e);
    }
  }
  const faltando = [];
  if (!env.DB) faltando.push('ligar o banco D1 com o nome DB');
  else if (!r.banco) faltando.push('conferir o banco D1 (deu erro ao acessar)');
  if (!r.senhaConfigurada) faltando.push('criar a variável secreta PAINEL_SENHA');
  r.mensagem = faltando.length
    ? 'Falta ' + faltando.join(' e ') + ' nas configurações do projeto no Cloudflare, e depois publicar de novo.'
    : 'Servidor pronto.';
  return json(r);
}

async function uso(env) {
  const res = await env.DB.prepare('SELECT COUNT(*) AS registros, COALESCE(SUM(qtd_fotos), 0) AS fotos FROM rdo_registros').all();
  const linha = (res.results && res.results[0]) || {};
  return json({
    registros: linha.registros || 0,
    fotos: linha.fotos || 0,
    tamanhoBytes: (res.meta && (res.meta.size_after ?? res.meta.sizeAfter)) ?? null,
    limiteGratisBytes: 500 * 1000 * 1000,
  });
}

/* ------------------------------------------------------ salvar registro */

async function salvarRegistro(request, env) {
  const tamanho = Number(request.headers.get('content-length') || 0);
  if (tamanho > MAX_CORPO) return json({ erro: 'Registro grande demais para enviar.' }, 413);

  let corpo;
  try { corpo = await request.json(); } catch { corpo = null; }
  if (!corpo || typeof corpo !== 'object' || Array.isArray(corpo)) {
    return json({ erro: 'Registro inválido.' }, 400);
  }

  const id = String(corpo.id ?? '').trim();
  if (!/^[A-Za-z0-9_.:-]{1,100}$/.test(id)) {
    return json({ erro: 'O registro está sem um identificador válido.' }, 400);
  }

  const { fotos: fotosBrutas, ...resto } = corpo;
  let fotos;
  try { fotos = normalizarFotos(fotosBrutas); }
  catch (e) { return json({ erro: e.message }, 400); }

  const dados = JSON.stringify(resto);
  if (dados.length > MAX_TAMANHO_DADOS) return json({ erro: 'Os dados do registro passaram do limite.' }, 413);

  // O aplicativo manda { id, codigo, criadoEm, registro: { data, empresa, nome, ... }, fotos }
  const campos = resto.registro && typeof resto.registro === 'object' ? { ...resto, ...resto.registro } : resto;
  const data = texto(campos, ['data', 'dataServico', 'dataRegistro', 'dia']);
  const empresa = texto(campos, ['empresa', 'empresaNome', 'nomeEmpresa', 'construtora']);
  const engenheiro = texto(campos, ['engenheiro', 'nomeEngenheiro', 'responsavel', 'nome']);

  const db = env.DB;
  const agora = new Date().toISOString();
  const lote = agora + '-' + Math.random().toString(36).slice(2, 8);

  // 1) grava as fotos novas (uma por vez, para não estourar limites de tamanho)
  for (let i = 0; i < fotos.length; i++) {
    const f = fotos[i];
    await db.prepare('INSERT INTO rdo_fotos (id, registro_id, lote, ordem, campo, meta, conteudo) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)')
      .bind(`${id}:${lote}:${i}`, id, lote, i, f.campo, f.meta, f.conteudo)
      .run();
  }

  // 2) grava (ou atualiza) o registro apontando para as fotos novas
  // 3) apaga as fotos antigas, se o registro já tinha sido enviado antes
  await db.batch([
    db.prepare(`INSERT INTO rdo_registros (id, data, empresa, engenheiro, dados, qtd_fotos, lote_fotos, recebido_em, atualizado_em)
                VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)
                ON CONFLICT (id) DO UPDATE SET
                  data = excluded.data, empresa = excluded.empresa, engenheiro = excluded.engenheiro,
                  dados = excluded.dados, qtd_fotos = excluded.qtd_fotos, lote_fotos = excluded.lote_fotos,
                  atualizado_em = excluded.atualizado_em`)
      .bind(id, data, empresa, engenheiro, dados, fotos.length, lote, agora),
    db.prepare('DELETE FROM rdo_fotos WHERE registro_id = ?1 AND lote <> ?2').bind(id, lote),
  ]);

  return json({ ok: true, id, fotos: fotos.length, recebidoEm: agora });
}

function normalizarFotos(lista) {
  if (lista == null) return [];
  if (!Array.isArray(lista)) lista = [lista];
  if (lista.length > MAX_FOTOS) throw new Error(`Cada registro aceita no máximo ${MAX_FOTOS} fotos.`);
  return lista.filter(item => item != null && item !== '').map((item, i) => {
    let campo = null;
    let conteudo = null;
    let meta = null;
    if (typeof item === 'string') {
      conteudo = item;
    } else if (typeof item === 'object') {
      campo = CAMPOS_FOTO.find(c => typeof item[c] === 'string' && item[c].startsWith('data:image/'));
      if (!campo) throw new Error(`A foto ${i + 1} não veio no formato de imagem esperado.`);
      const { [campo]: valor, ...outros } = item;
      conteudo = valor;
      meta = Object.keys(outros).length ? JSON.stringify(outros) : null;
    }
    if (typeof conteudo !== 'string' || !/^data:image\/(jpeg|jpg|png|webp|gif);base64,/i.test(conteudo)) {
      throw new Error(`A foto ${i + 1} não veio no formato de imagem esperado.`);
    }
    if (conteudo.length > MAX_TAMANHO_FOTO) {
      throw new Error(`A foto ${i + 1} ficou grande demais. Tire a foto de novo com resolução menor.`);
    }
    return { campo, meta, conteudo };
  });
}

/* ---------------------------------------------------------------- login */

function senhaPainel(env) {
  return String(env.PAINEL_SENHA ?? '').trim();
}

async function login(request, env) {
  const senha = senhaPainel(env);
  if (!senha) {
    return json({ erro: 'A senha do painel ainda não foi configurada no Cloudflare. Crie a variável secreta PAINEL_SENHA nas configurações do projeto e publique de novo.' }, 503);
  }

  const ip = request.headers.get('CF-Connecting-IP') || 'desconhecido';
  const agora = Date.now();
  const desde = agora - JANELA_LOGIN_MS;
  const erros = await env.DB.prepare('SELECT COUNT(*) AS n FROM rdo_tentativas_login WHERE ip = ?1 AND em > ?2').bind(ip, desde).first('n');
  if (erros >= TENTATIVAS_LOGIN) {
    return json({ erro: 'Muitas tentativas com a senha errada. Espere 15 minutos e tente de novo.' }, 429);
  }

  let corpo;
  try { corpo = await request.json(); } catch { corpo = null; }
  const digitada = String((corpo && corpo.senha) ?? '').trim();

  if (!digitada || !(await iguais(digitada, senha))) {
    await env.DB.batch([
      env.DB.prepare('INSERT INTO rdo_tentativas_login (ip, em) VALUES (?1, ?2)').bind(ip, agora),
      env.DB.prepare('DELETE FROM rdo_tentativas_login WHERE em < ?1').bind(agora - 24 * 60 * 60 * 1000),
    ]);
    return json({ erro: 'Senha incorreta.' }, 401);
  }

  await env.DB.prepare('DELETE FROM rdo_tentativas_login WHERE ip = ?1').bind(ip).run();
  const expira = agora + VALIDADE_TOKEN_MS;
  return json({ ok: true, token: await criarToken(senha, expira), expira });
}

async function exigirToken(request, env) {
  const senha = senhaPainel(env);
  if (!senha) {
    return json({ erro: 'A senha do painel ainda não foi configurada no Cloudflare (variável PAINEL_SENHA).' }, 503);
  }
  const cab = request.headers.get('Authorization') || '';
  const token = cab.startsWith('Bearer ') ? cab.slice(7).trim() : '';
  if (!token || !(await tokenValido(token, senha))) {
    return json({ erro: 'Sessão do painel expirada. Entre de novo com a senha.', precisaLogin: true }, 401);
  }
  return null;
}

const codificador = new TextEncoder();

async function chave(senha) {
  return crypto.subtle.importKey('raw', codificador.encode('diario-obra:' + senha), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

async function criarToken(senha, expira) {
  const carga = b64url(codificador.encode(JSON.stringify({ exp: expira })));
  const assinatura = await crypto.subtle.sign('HMAC', await chave(senha), codificador.encode(carga));
  return carga + '.' + b64url(new Uint8Array(assinatura));
}

async function tokenValido(token, senha) {
  const [carga, assinatura] = token.split('.');
  if (!carga || !assinatura) return false;
  let ok = false;
  try {
    ok = await crypto.subtle.verify('HMAC', await chave(senha), deB64url(assinatura), codificador.encode(carga));
  } catch { return false; }
  if (!ok) return false;
  try {
    const { exp } = JSON.parse(new TextDecoder().decode(deB64url(carga)));
    return typeof exp === 'number' && exp > Date.now();
  } catch { return false; }
}

async function iguais(a, b) {
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', codificador.encode(a)),
    crypto.subtle.digest('SHA-256', codificador.encode(b)),
  ]);
  const va = new Uint8Array(ha);
  const vb = new Uint8Array(hb);
  let dif = 0;
  for (let i = 0; i < va.length; i++) dif |= va[i] ^ vb[i];
  return dif === 0;
}

function b64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function deB64url(texto) {
  const s = atob(texto.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((texto.length + 3) % 4));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/* ------------------------------------------------------- ler registros */

async function listarRegistros(env, url) {
  const de = dataParam(url.searchParams.get('de'));
  const ate = dataParam(url.searchParams.get('ate'));
  const empresa = (url.searchParams.get('empresa') || '').trim() || null;
  const limite = Math.min(Math.max(parseInt(url.searchParams.get('limite') || '5000', 10) || 5000, 1), 20000);

  const res = await env.DB.prepare(`
    SELECT id, data, empresa, engenheiro, dados, qtd_fotos, recebido_em, atualizado_em
      FROM rdo_registros
     WHERE (?1 IS NULL OR data >= ?1)
       AND (?2 IS NULL OR data <= ?2)
       AND (?3 IS NULL OR empresa = ?3)
     ORDER BY data DESC, recebido_em DESC
     LIMIT ?4`).bind(de, ate, empresa, limite).all();

  const registros = (res.results || []).map(montarRegistro);
  return json({ registros, total: registros.length, limite });
}

async function obterRegistro(env, id) {
  const linha = await env.DB.prepare(`
    SELECT id, data, empresa, engenheiro, dados, qtd_fotos, lote_fotos, recebido_em, atualizado_em
      FROM rdo_registros WHERE id = ?1`).bind(id).first();
  if (!linha) return json({ erro: 'Registro não encontrado.' }, 404);

  const res = await env.DB.prepare(`
    SELECT campo, meta, conteudo FROM rdo_fotos
     WHERE registro_id = ?1 AND lote = ?2
     ORDER BY ordem`).bind(id, linha.lote_fotos || '').all();

  const registro = montarRegistro(linha);
  registro.fotos = (res.results || []).map(f => {
    if (!f.campo) return f.conteudo;
    let meta = {};
    try { meta = f.meta ? JSON.parse(f.meta) : {}; } catch { meta = {}; }
    return { ...meta, [f.campo]: f.conteudo };
  });
  return json({ registro });
}

async function excluirRegistro(env, id) {
  const res = await env.DB.batch([
    env.DB.prepare('DELETE FROM rdo_fotos WHERE registro_id = ?1').bind(id),
    env.DB.prepare('DELETE FROM rdo_registros WHERE id = ?1').bind(id),
  ]);
  const apagados = (res[1] && res[1].meta && res[1].meta.changes) || 0;
  if (!apagados) return json({ erro: 'Registro não encontrado.' }, 404);
  return json({ ok: true, id });
}

function montarRegistro(linha) {
  let dados = {};
  try { dados = JSON.parse(linha.dados) || {}; } catch { dados = {}; }
  return {
    ...dados,
    id: linha.id,
    _servidor: {
      qtdFotos: linha.qtd_fotos,
      recebidoEm: linha.recebido_em,
      atualizadoEm: linha.atualizado_em,
    },
  };
}

/* ------------------------------------------------------------ utilidades */

function texto(obj, chaves) {
  for (const c of chaves) {
    const v = obj[c];
    if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 200);
    if (v && typeof v === 'object' && typeof v.nome === 'string' && v.nome.trim()) return v.nome.trim().slice(0, 200);
  }
  return null;
}

function dataParam(v) {
  return v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
}

function json(corpo, status = 200) {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
