# Dashboard de Vendas — Cristais Gramado

Acompanhamento diário das vendas por **seção, setor, vendedor e dia**, com metas **base, ideal, super e sonho**
mensais particionadas em **dezenas**, importação da planilha do ERP, busca automática via **webhook** e
relatórios com a logo (PDF e Excel).

## Como rodar

Requisito: Node.js 22.5+ (testado no 24).

1. Dê dois cliques em `iniciar.bat` (instala dependências, cria o `.env` e abre o navegador), **ou**:
   ```
   npm install
   copy .env.example .env
   npm start
   ```
2. Acesse http://localhost:3000

Os dados ficam em `dados/cristais.db` (SQLite). Faça backup dessa pasta.

## Primeiro administrador

Todo autocadastro entra como **Usuário**. Para criar o primeiro admin, use uma das opções:

- Preencha `ADMIN_USER` e `ADMIN_PASSWORD` no `.env` antes da primeira execução (o admin é criado se ainda não existir nenhum), **ou**
- `node scripts/admin.js criar-admin <usuario> <senha>` / `node scripts/admin.js promover-admin <usuario>`

Nos dois casos a troca de senha é exigida no primeiro login.

## Níveis de acesso

| Nível | O que pode fazer |
|---|---|
| Usuário | Vê o dashboard e relatórios **apenas das próprias vendas** (o admin vincula o usuário a um vendedor) e a própria meta (a cadastrada para ele ou, na falta de metas por vendedor, a média da loja). |
| Líder | Vê tudo, importa planilhas e busca dados pelo webhook. |
| Gerente | + cadastra metas, configura webhook e base de cálculo, exclui dias importados. |
| Administrador | + aba **Usuários**: muda nível, redefine senha, ativa/desativa contas, vincula vendedor, vê o log de ações. |

Segurança: senhas com bcrypt, sessão em cookie HttpOnly (expira após 8h de inatividade), bloqueio de 15 min após 5
tentativas erradas, permissões checadas no servidor. Em produção, rode atrás de HTTPS e defina `COOKIE_SECURE=1`.

## Importação diária

Aba **Importar dados** → escolha o `.xlsx` "Listagem de vendas por vendedor" → confira o resumo → **informe o dia
das vendas** (a planilha não traz essa informação) → Gravar. Importar de novo o mesmo dia substitui os dados
daquele dia (com confirmação). O leitor identifica automaticamente as seções (ex.: "Venda", "Venda Produção Studio
Filial"), os setores e se a venda é comissionada ou não, e confere a soma com a coluna Total da planilha.

## Metas

Aba **Metas**: escolha o mês e o escopo (Loja geral, uma seção ou um setor), informe as 4 metas mensais e
distribua nas 3 dezenas (01–10, 11–20, 21–fim) — proporcional aos dias, por percentuais ou valores livres.
A gravação só é aceita quando a soma das dezenas é igual à meta mensal em cada nível.
Em **Metas por vendedor** informe a meta mensal (base, ideal, super, sonho) de cada vendedor; as dezenas são
divididas automaticamente e podem ser ajustadas uma a uma, por nível, desde que somem a meta mensal do vendedor.
Se houver qualquer meta de vendedor no mês, **a meta da loja passa a ser a soma das metas dos vendedores** (mês e
cada dezena) e não pode ser digitada; a meta média (loja ÷ nº de vendedores) só vale nos meses sem metas por vendedor.
Em **Configurações** escolha se as metas comparam com vendas comissionadas (igual ao "Total" da listagem) ou todas.

## Webhook (banco de dados)

Em **Configurações** informe a URL, método, nome do parâmetro de data e o token (cabeçalho). O sistema chama
`URL?data=AAAA-MM-DD` (GET) ou envia `{"data":"AAAA-MM-DD"}` (POST) e espera:

```json
{ "data": "2026-10-03",
  "vendas": [ { "secao": "Venda", "vendedor": "NOME DO VENDEDOR", "setor": "Cristais", "comissionado": true, "valor": 270.0 } ] }
```

Pode também devolver uma lista simples com `data` em cada item (vários dias de uma vez). Há atualização automática
opcional (a cada N minutos, buscando hoje ou ontem) e busca manual por período na aba Importar.

## Acesso fora da rede (GitHub Pages)

Aba **Usuários → Acesso externo (GitHub)**, só para o Administrador:

1. Cada pessoa define a própria **Senha externa** (link no topo, ao lado de "Alterar senha"), confirmando a senha do
   sistema. O administrador também pode definir ou trocar em **Definir senha**.
2. Clique em **Gerar arquivos para o GitHub**: a pasta `github` (ao lado de `dashboard`) recebe `index.html`
   (página, sem dados) e `dados.json` (base criptografada). Outra pasta: variável `PASTA_GITHUB` no `.env`.
3. No GitHub: crie um repositório **só para isso**, use *Add file → Upload files* com o conteúdo da pasta `github`,
   e em *Settings → Pages* escolha *Deploy from a branch*, `main`, `/ (root)`.
4. A cada atualização, gere de novo e envie o `dados.json` (o `index.html` só quando o sistema mudar).

**Nunca envie a pasta `dashboard`** (`dados/` e `.env` contêm a base real e senhas).

A página é só de consulta (dashboard e relatórios). Como não há servidor, a permissão é feita por criptografia:
AES-256-GCM, chave por pessoa via PBKDF2 (600 mil iterações) a partir de usuário + senha externa (mín. 14 caracteres,
diferente da senha do sistema).
Usuário abre só as próprias vendas e metas; líder ou acima, tudo. Nomes e valores não aparecem no arquivo.
Limites: sem autocadastro, troca de senha ou registro de acessos; o bloqueio após 5 tentativas é só da tela; e quem já
baixou um `dados.json` antigo (ou o histórico do repositório) continua podendo abri-lo com a senha da época. Num
repositório público, quem copiar o `dados.json` pode testar senhas sem limite: senhas externas longas e únicas são essenciais.

## Relatórios

Aba **Relatórios**: mês completo, uma dezena ou um dia específico. "Imprimir / salvar PDF" gera o relatório com a
logo, metas, dezenas, gráfico de evolução, setores, vendedor × setor e diário. "Baixar Excel" gera a planilha de
acompanhamento (com a logo) em 3 abas: Resumo, Vendedores e Diário.
