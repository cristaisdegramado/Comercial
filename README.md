# Cristais Gramado · Acompanhamento de Vendas

Página de consulta das vendas e metas, para uso fora da rede da loja.

- **Acesso:** cada pessoa entra com o usuário dela e um código de acesso entregue pelo administrador.
- **Permissões:** cada código abre só o que aquela pessoa pode ver. O arquivo `dados.json` é criptografado e não
  contém nomes nem valores legíveis.
- **Origem dos dados:** a página não tem servidor. Os dados vêm do sistema interno, que gera um novo `dados.json`
  a cada atualização.

## Arquivos

| Arquivo | O que é |
|---|---|
| `index.html` | A página (não contém dados) |
| `dados.json` | Base criptografada, atualizada pelo administrador |
| `robots.txt`, `.nojekyll` | Impedem a indexação por buscadores e o processamento do Jekyll |

## Publicar no GitHub Pages

*Settings → Pages → Build and deployment*: *Deploy from a branch*, branch `main`, pasta `/ (root)`.

## Atualizar

Substitua o `dados.json` (*Add file → Upload files*) pelo arquivo novo gerado no sistema interno.
O `index.html` só precisa ser substituído quando o sistema mudar.
