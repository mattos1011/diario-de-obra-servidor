-- ============================================================
-- Diário de Obra · schema.sql
-- Banco compartilhado (Cloudflare D1) para o painel ver os
-- registros de todos os responsáveis pela obra, não só os deste aparelho.
--
-- Rode uma vez, depois de criar o banco:
--   wrangler d1 execute diario-obra-db --remote --file=./schema.sql
-- ============================================================

CREATE TABLE IF NOT EXISTS registros (
  codigo TEXT PRIMARY KEY,
  nome TEXT NOT NULL,
  data TEXT NOT NULL,
  clima TEXT NOT NULL DEFAULT '',        -- registros antigos (um clima só para o dia)
  clima_manha TEXT NOT NULL DEFAULT '',
  clima_tarde TEXT NOT NULL DEFAULT '',
  turno TEXT NOT NULL DEFAULT '',          -- registros antigos (o turno saiu do formulário)
  empresa TEXT NOT NULL,
  cep TEXT NOT NULL DEFAULT '',
  logradouro TEXT NOT NULL,
  numero TEXT DEFAULT '',
  bairro TEXT NOT NULL,
  cidade TEXT NOT NULL,
  uf TEXT NOT NULL,
  referencia TEXT DEFAULT '',
  atividade TEXT NOT NULL,
  metodo TEXT NOT NULL,
  diametro TEXT NOT NULL,
  tipo_obra TEXT NOT NULL DEFAULT '',
  producao REAL NOT NULL DEFAULT 0,
  pi_qtd INTEGER NOT NULL DEFAULT 0,
  pi_profundidade REAL NOT NULL DEFAULT 0,
  pv_qtd INTEGER NOT NULL DEFAULT 0,
  pv_profundidade REAL NOT NULL DEFAULT 0,
  ocorrencias TEXT NOT NULL DEFAULT '[]',
  descricao TEXT DEFAULT '',
  qtd_fotos INTEGER NOT NULL DEFAULT 0,
  preenchido_em TEXT,
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Banco criado antes do clima por período? Rode uma vez:
--   ALTER TABLE registros ADD COLUMN clima_manha TEXT NOT NULL DEFAULT '';
--   ALTER TABLE registros ADD COLUMN clima_tarde TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_registros_empresa ON registros(empresa);
CREATE INDEX IF NOT EXISTS idx_registros_data ON registros(data);
