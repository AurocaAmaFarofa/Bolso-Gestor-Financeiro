-- ============================================================
-- Bolso — esquema completo (versão atual do código) para MySQL/TiDB.
-- Rode no DBeaver com o banco `bolso` selecionado: Alt+X (executar script).
-- Pode rodar mais de uma vez (CREATE TABLE IF NOT EXISTS).
-- ============================================================

CREATE DATABASE IF NOT EXISTS bolso CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE bolso;

CREATE TABLE IF NOT EXISTS usuarios (
  id INT NOT NULL AUTO_INCREMENT,
  nome VARCHAR(100) NOT NULL,
  email VARCHAR(255) NOT NULL,
  senha_hash VARCHAR(255) NOT NULL,
  criado_em TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  role VARCHAR(20) NOT NULL DEFAULT 'usuario',
  google_id VARCHAR(255) DEFAULT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY email (email),
  UNIQUE KEY google_id (google_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS convites (
  id INT NOT NULL AUTO_INCREMENT,
  email VARCHAR(255) DEFAULT NULL,
  token_hash VARCHAR(64) NOT NULL,
  expira_em DATETIME NOT NULL,
  usado TINYINT(1) NOT NULL DEFAULT 0,
  criado_em TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY token_hash (token_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS recuperar_senha (
  id INT NOT NULL AUTO_INCREMENT,
  usuario_id INT NOT NULL,
  token VARCHAR(64) NOT NULL,
  expira_em DATETIME NOT NULL,
  usado TINYINT(1) NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  KEY usuario_id (usuario_id),
  CONSTRAINT recuperar_senha_ibfk_1 FOREIGN KEY (usuario_id) REFERENCES usuarios (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS confirmacoes_exclusao (
  id INT NOT NULL AUTO_INCREMENT,
  usuario_id INT NOT NULL,
  codigo_hash CHAR(64) NOT NULL,
  expira_em DATETIME NOT NULL,
  tentativas INT NOT NULL DEFAULT 0,
  usado TINYINT(1) NOT NULL DEFAULT 0,
  criado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY usuario_id (usuario_id),
  CONSTRAINT confirmacoes_exclusao_ibfk_1 FOREIGN KEY (usuario_id) REFERENCES usuarios (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS categorias_gasto (
  id INT NOT NULL AUTO_INCREMENT,
  usuario_id INT NOT NULL,
  nome VARCHAR(100) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_categoria_usuario_nome (usuario_id, nome),
  CONSTRAINT fk_categorias_usuario FOREIGN KEY (usuario_id) REFERENCES usuarios (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS bancos (
  id INT NOT NULL AUTO_INCREMENT,
  nome VARCHAR(100) NOT NULL,
  saldoInicial DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  mesCriado VARCHAR(7) NOT NULL,
  usuarioId INT DEFAULT NULL,
  cor VARCHAR(7) DEFAULT NULL,
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS lancamentos (
  id INT NOT NULL AUTO_INCREMENT,
  tipo VARCHAR(20) NOT NULL,
  valor DECIMAL(10,2) NOT NULL,
  categoria_id INT NOT NULL,
  descricao VARCHAR(255) DEFAULT NULL,
  forma VARCHAR(50) DEFAULT NULL,
  data BIGINT NOT NULL,
  mesAno VARCHAR(7) NOT NULL,
  bancoId VARCHAR(100) NOT NULL,
  usuarioId INT DEFAULT NULL,
  grupoId CHAR(36) DEFAULT NULL,
  reservaId INT DEFAULT NULL,
  fora_reserva_fatura TINYINT(1) NOT NULL DEFAULT 0,
  cartaoId INT DEFAULT NULL,
  PRIMARY KEY (id),
  KEY fk_lancamentos_categoria (categoria_id),
  KEY idx_lancamentos_grupo (grupoId),
  CONSTRAINT fk_lancamentos_categoria FOREIGN KEY (categoria_id) REFERENCES categorias_gasto (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS metas (
  id INT NOT NULL AUTO_INCREMENT,
  usuario_id INT NOT NULL,
  categoria_id INT NOT NULL,
  valor_max DECIMAL(10,2) NOT NULL,
  mes_ano VARCHAR(7) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_meta_categoria_mes (usuario_id, categoria_id, mes_ano),
  KEY fk_metas_categoria (categoria_id),
  CONSTRAINT fk_metas_categoria FOREIGN KEY (categoria_id) REFERENCES categorias_gasto (id) ON DELETE CASCADE,
  CONSTRAINT fk_metas_usuario FOREIGN KEY (usuario_id) REFERENCES usuarios (id) ON DELETE CASCADE,
  CONSTRAINT chk_meta_valor CHECK (valor_max > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS reservas (
  id INT NOT NULL AUTO_INCREMENT,
  nome VARCHAR(100) NOT NULL,
  valor DECIMAL(10,2) NOT NULL,
  usuarioId INT DEFAULT NULL,
  tem_meta TINYINT(1) NOT NULL DEFAULT 0,
  valor_meta DECIMAL(10,2) DEFAULT NULL,
  mes_criado VARCHAR(7) DEFAULT NULL,
  mes_duracao INT DEFAULT NULL,
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS gastos_fixos (
  id INT NOT NULL AUTO_INCREMENT,
  usuario_id INT NOT NULL,
  nome VARCHAR(100) NOT NULL,
  valor DECIMAL(10,2) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pendente',
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS cartoes (
  id INT NOT NULL AUTO_INCREMENT,
  usuarioId INT NOT NULL,
  bancoId INT NOT NULL,
  nome VARCHAR(80) NOT NULL,
  dia_fechamento TINYINT NOT NULL,
  dia_vencimento TINYINT NOT NULL,
  limite DECIMAL(12,2) DEFAULT NULL,
  reservar_fatura TINYINT(1) NOT NULL DEFAULT 0,
  criado_em TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_cartoes_usuario (usuarioId),
  KEY idx_cartoes_banco (bancoId),
  CONSTRAINT fk_cartoes_usuario FOREIGN KEY (usuarioId) REFERENCES usuarios (id) ON DELETE CASCADE,
  CONSTRAINT chk_cartoes_fechamento CHECK (dia_fechamento BETWEEN 1 AND 31),
  CONSTRAINT chk_cartoes_vencimento CHECK (dia_vencimento BETWEEN 1 AND 31)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS fatura_pagamentos (
  id INT NOT NULL AUTO_INCREMENT,
  usuarioId INT NOT NULL,
  cartaoId INT NOT NULL,
  fatura_mes VARCHAR(7) NOT NULL,
  valor DECIMAL(12,2) NOT NULL,
  data DATE NOT NULL,
  bancoId INT NOT NULL,
  criado_em TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_pagamentos_cartao (cartaoId),
  CONSTRAINT fk_pagamentos_cartao FOREIGN KEY (cartaoId) REFERENCES cartoes (id) ON DELETE CASCADE,
  CONSTRAINT chk_pagamentos_valor CHECK (valor > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS investimentos (
  id INT NOT NULL AUTO_INCREMENT,
  usuarioId INT NOT NULL,
  nome VARCHAR(120) NOT NULL,
  instituicao VARCHAR(80) DEFAULT NULL,
  tipo VARCHAR(30) NOT NULL DEFAULT 'CDB',
  percentual_cdi DECIMAL(7,3) NOT NULL,
  liquidez VARCHAR(40) NOT NULL DEFAULT 'Diária',
  vencimento DATE DEFAULT NULL,
  data_inicio DATE NOT NULL,
  criado_em TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_investimentos_usuario (usuarioId),
  CONSTRAINT fk_investimentos_usuario FOREIGN KEY (usuarioId) REFERENCES usuarios (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS investimento_movimentos (
  id INT NOT NULL AUTO_INCREMENT,
  investimento_id INT NOT NULL,
  usuarioId INT NOT NULL,
  tipo VARCHAR(10) NOT NULL,
  valor DECIMAL(14,2) NOT NULL,
  data DATE NOT NULL,
  dono VARCHAR(60) NOT NULL,
  lancamento_id INT DEFAULT NULL,
  criado_em TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_movimentos_investimento (investimento_id),
  CONSTRAINT fk_movimentos_investimento FOREIGN KEY (investimento_id) REFERENCES investimentos (id) ON DELETE CASCADE,
  CONSTRAINT chk_movimento_tipo CHECK (tipo IN ('aporte', 'resgate')),
  CONSTRAINT chk_movimento_valor CHECK (valor > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS investimento_conferencias (
  id INT NOT NULL AUTO_INCREMENT,
  investimento_id INT NOT NULL,
  usuarioId INT NOT NULL,
  data DATE NOT NULL,
  saldo_bruto DECIMAL(14,2) NOT NULL,
  criado_em TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_conferencia_dia (investimento_id, data),
  CONSTRAINT fk_conferencias_investimento FOREIGN KEY (investimento_id) REFERENCES investimentos (id) ON DELETE CASCADE,
  CONSTRAINT chk_conferencia_valor CHECK (saldo_bruto > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS cdi_diario (
  data DATE NOT NULL,
  taxa DECIMAL(12,8) NOT NULL,
  PRIMARY KEY (data)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
