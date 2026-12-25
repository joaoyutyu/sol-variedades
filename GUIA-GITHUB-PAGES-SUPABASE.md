# Guia passo a passo: GitHub Pages + Supabase

Este guia é para o site SOL VARIEDADES, com um único `index.html`. O HTML já
tem integração com Supabase para catálogo, configurações, contas de clientes,
recuperação de senha e painel administrativo. Ainda é necessário configurar as
credenciais públicas, autenticação e executar o SQL no seu projeto.

> **Importante:** a URL e a chave pública do projeto já estão configuradas no
> HTML. As tabelas e políticas RLS ainda precisam ser criadas no projeto. Quando
> o banco estiver conectado, ele não importará os produtos demonstrativos:
> cadastre os produtos reais pelo painel. O login antigo com senha embutida foi
> removido; a autorização administrativa depende do Supabase Auth e da tabela
> `admin_users`. Os clientes usam a mesma autenticação Supabase, mas não recebem
> acesso ao painel administrativo.

## 1. O que você vai precisar

- Uma conta no [GitHub](https://github.com/).
- Uma conta no [Supabase](https://supabase.com/).
- O Git instalado no computador, se for publicar pelo terminal.
- O endereço do site depois da publicação, que terá o formato
  `https://SEU-USUARIO.github.io/NOME-DO-REPOSITORIO/`.

O GitHub Pages hospeda os arquivos estáticos. O Supabase fornece autenticação e
banco de dados. A chave pública do Supabase pode estar no navegador **somente**
porque as permissões serão aplicadas no banco com RLS. Nunca coloque a chave
`service_role`/secret em `index.html`, no GitHub ou em qualquer código do site.

## 2. Publicar o site no GitHub Pages

1. No GitHub, crie um repositório para o site. Se o repositório existente ainda
   não estiver ligado ao GitHub, crie-o sem adicionar README, licença ou `.gitignore`
   para evitar conflitos com os arquivos locais.
2. Envie `index.html` e `.nojekyll` para a raiz do repositório. O `.nojekyll` já
   existe no projeto; mantenha-o.
3. Antes de enviar, confira os arquivos que serão publicados e não inclua senhas,
   arquivos `.env`, chaves secretas ou cópias de dados de clientes.
4. No GitHub, abra **Settings → Pages**.
5. Em **Build and deployment**, escolha **Deploy from a branch**; selecione a
   branch `main` (ou a branch usada pelo projeto) e a pasta `/ (root)`. Salve.
6. Aguarde a publicação e abra a URL informada nessa tela. Ela pode levar alguns
   minutos para ficar disponível.

Se preferir usar o terminal no Windows, entre na pasta do projeto e confira
primeiro `git status` e `git remote -v`. Adicione o endereço do GitHub como
`origin` apenas se ainda não existir; depois envie a branch atual. Por exemplo,
se a branch for `main`:

```powershell
git remote add origin https://github.com/SEU-USUARIO/NOME-DO-REPOSITORIO.git
git add index.html .nojekyll GUIA-GITHUB-PAGES-SUPABASE.md
git commit -m "Publica o site e adiciona guia de configuração"
git push -u origin main
```

Se `origin` já existir, não repita `git remote add`. Se a branch tiver outro nome,
use esse nome no `git push`. Só inclua no commit os arquivos que você quer publicar.

## 3. Criar o projeto Supabase

1. No painel do Supabase, crie um projeto e escolha uma senha forte para o banco.
   Guarde essa senha em um gerenciador de senhas; ela não é a senha de login do
   painel do site.
2. Escolha uma região próxima dos clientes, se disponível.
3. Aguarde o projeto terminar de provisionar.
4. No painel, abra **Project Settings → API** (o nome pode aparecer como
   **API Keys**) e copie o **Project URL** e a chave **publishable**. Projetos
   antigos também podem mostrar a chave `anon`; ela é a chave pública legada.
   Não copie nem use a chave `service_role`/secret no site.
5. Abra **SQL Editor**, crie uma consulta, cole o conteúdo de
   [supabase_setup.sql](./supabase_setup.sql) e execute o script uma vez.

## 4. Criar tabelas e proteger o banco

O arquivo [supabase_setup.sql](./supabase_setup.sql) cria as tabelas de produtos,
configurações e administradores, ativa RLS e define as políticas de acesso. Em
projetos existentes, execute o script novamente para adicionar a coluna `images`
e permitir até três fotos por produto.
Visitantes podem consultar o catálogo e as configurações públicas; somente usuários
autenticados cadastrados como administradores podem alterá-los. O script pode ser
usado diretamente, sem depender deste guia, mas deve ser executado uma única vez.

RLS (Row Level Security) é o que protege os dados quando o navegador acessa o
Supabase diretamente. Não desative RLS para “fazer funcionar”. O SQL deve ser
executado com uma conta administrativa do projeto, e não pelo JavaScript do site.

## 5. Criar o usuário administrador

1. No painel do Supabase, abra **Authentication → Users** e crie/invite o usuário
   administrador usando o e-mail que será usado para entrar no painel do site.
2. Copie o UUID desse usuário.
3. No **SQL Editor**, execute o comando abaixo substituindo o UUID pelo valor
   copiado:

```sql
insert into public.admin_users (user_id)
values ('UUID-DO-USUARIO-AQUI');
```

Somente adicione pessoas de confiança nessa tabela. Para remover o acesso, apague
a linha correspondente em `admin_users` e, se necessário, desative o usuário em
**Authentication → Users**. Não crie uma tela pública de cadastro de administradores.
Depois da configuração, abra `https://SEU-USUARIO.github.io/NOME-DO-REPOSITORIO/?admin`
ou use o acesso administrativo privado do site para exibir o login exclusivo do administrador.

## Contas de usuários públicos

A opção **Conta** no site é destinada aos clientes. Pelo modal da conta, o cliente pode:

- Criar uma conta com nome, e-mail e senha.
- Entrar com e-mail e senha.
- Alterar o nome exibido no perfil.
- Alterar a própria senha.
- Solicitar redefinição de senha por e-mail.
- Encerrar a sessão.

Esses usuários não são inseridos automaticamente em `admin_users`. Portanto, eles
podem fazer login no site, mas não podem abrir ou modificar o painel administrativo.
Para confirmar contas por e-mail, mantenha a confirmação de cadastro ativa em
**Authentication → Providers → Email** ou configure o fluxo desejado no Supabase.

## 6. Configurar URLs de autenticação

Em **Authentication → URL Configuration**:

1. Defina **Site URL** como o endereço publicado completo, incluindo o nome do
   repositório e a barra final, por exemplo
   `https://SEU-USUARIO.github.io/NOME-DO-REPOSITORIO/`.
2. Adicione esse mesmo endereço em **Redirect URLs**. Se a redefinição abrir em
   `?admin`, adicione também `https://SEU-USUARIO.github.io/NOME-DO-REPOSITORIO/#admin`
   ou a URL completa correspondente ao modo usado.
3. Para testar localmente, adicione também `http://localhost:8000/`.
4. Se configurar um domínio próprio depois, adicione também o domínio e os
   redirecionamentos correspondentes.

Para redefinição de senha, configure uma Redirect URL que aponte para a página
publicada do site sem `#admin`. Ao abrir o link recebido por e-mail, o site deve
mostrar automaticamente o modal **Criar nova senha**. Depois de salvar, o usuário
pode entrar novamente com a nova senha.

Para testar localmente, inicie um servidor na pasta do site:

```powershell
py -m http.server 8000
```

Abra `http://localhost:8000/`. Não use `file:///...` para testar autenticação.
Se o comando `py` não existir, mas o Node.js estiver instalado, use:

```powershell
node -e "const fs=require('fs');require('http').createServer((req,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');fs.createReadStream('index.html').pipe(res)}).listen(8000,'127.0.0.1')"
```

Encerre o servidor local com `Ctrl+C` quando terminar.

## 7. Configurar o HTML para conectar ao Supabase

O HTML já carrega a biblioteca Supabase JS v2 e tem as credenciais públicas do
projeto configuradas no início do script principal, perto do final do
`index.html`. Se trocar de projeto, atualize as constantes:

```js
const SUPABASE_URL = 'https://SEU-PROJETO.supabase.co';
const SUPABASE_PUBLIC_KEY = 'SUA_CHAVE_PUBLISHABLE';
```

Use o **Project URL** e a chave **publishable** (ou a `anon` legada) do mesmo
projeto. Esses valores ficam visíveis no navegador; isso é esperado. A segurança
depende das políticas RLS da etapa 4. **Não** use senha do banco, `service_role`
ou qualquer chave secret.

## 8. Como a integração do HTML funciona

Com as constantes preenchidas e o SQL aplicado, o HTML:

1. Carrega produtos e configurações públicas do banco antes de renderizar o
   catálogo. O nome `old_price` do banco é convertido para `oldPrice` no JavaScript.
2. Permite ao administrador incluir, editar e excluir produtos, salvar cupom,
   frete e até três banners no Supabase.
3. Permite ao cliente criar conta, entrar, atualizar nome e senha e solicitar
   redefinição de senha pelo Supabase Auth.
4. Só mostra o painel administrativo se o usuário autenticado estiver cadastrado
   em `admin_users`. Isso mantém clientes e administradores separados.
5. Exibe erros quando não consegue carregar ou gravar dados; não grava o catálogo
   no `localStorage`.

Os 12 produtos que aparecem sem configuração são apenas demonstração. Eles não
são copiados automaticamente para o banco. Depois da conexão, um banco vazio
mostra o catálogo vazio; cadastre os produtos reais pelo painel em `?admin`.

## 9. Imagens, estoque e pedidos

- O painel pode enviar fotos para o bucket público `product-images`, limitado a
  JPG, PNG e WEBP com até 5 MB. Ele também aceita URL externa como alternativa.
  Ao excluir ou substituir uma foto enviada ao Storage, o arquivo antigo é removido.
- Banners podem ser cadastrados por upload ou URL, em até três imagens.
- O carrinho e a finalização atual abrem o WhatsApp; eles não registram pedidos
  nem pagamentos no banco. O formulário da newsletter informa que o cadastro ainda
  não está ativo e não salva o e-mail.
- A abertura do WhatsApp não confirma a venda e, por isso, não reduz o estoque.
  Até existir uma confirmação de pedido no servidor, atualize o estoque pelo
  painel depois de confirmar a venda. Para automatizar, use uma função transacional/RPC.
- Não armazene dados de cartão no Supabase nem no site. Para pagamentos online,
  use um provedor de pagamento e uma integração de servidor apropriada.
- Antes de armazenar e-mails, endereços ou pedidos, defina aviso de privacidade,
  consentimento quando aplicável, prazo de retenção e acesso restrito (LGPD).

## 10. Testes antes de divulgar

- [ ] A URL do GitHub Pages abre em computador e celular.
- [ ] Visitantes conseguem ler o catálogo sem fazer login.
- [ ] Cliente consegue criar conta, entrar e abrir seu perfil pela opção Conta.
- [ ] Cliente consegue alterar nome e senha e solicitar redefinição por e-mail.
- [ ] Um usuário comum não consegue inserir, editar ou apagar produtos.
- [ ] O administrador cadastrado consegue entrar com e-mail e senha.
- [ ] Um administrador consegue criar, editar e excluir produto; as alterações
      aparecem em outro navegador após recarregar.
- [ ] Cupom, frete e banners persistem depois de recarregar e aparecem corretamente.
- [ ] Foto enviada ao Storage aparece no produto e é removida ao excluir o produto.
- [ ] Um usuário que não está em `admin_users` não consegue abrir/gravar dados
      administrativos, mesmo chamando a API diretamente.
- [ ] Nenhuma chave secret ou senha do banco está no código publicado.
- [ ] Erros de rede/login/gravação são exibidos; não aparecem mensagens falsas de sucesso.
- [ ] O site informa que newsletter e pedidos não são persistidos até existir
      uma integração específica.

## Problemas comuns

- **O site abre, mas a URL `/NOME-DO-REPOSITORIO/` dá erro:** verifique se
  `index.html` está na raiz da branch e se o GitHub Pages está configurado para
  publicar essa branch e `/ (root)`.
- **O login volta para uma página inválida:** confira o endereço completo em
  **Authentication → URL Configuration**, inclusive o caminho do repositório.
- **Erro `row-level security` ao salvar:** confirme que o usuário está em
  `admin_users`, que a sessão Supabase está ativa e que as políticas SQL foram
  criadas; não resolva desativando RLS.
- **A chave não funciona:** confira se copiou o Project URL e a chave pública do
  mesmo projeto. Nunca substitua a chave pública pela `service_role`.
- **O catálogo não carrega:** veja o console do navegador e os logs do Supabase;
  confira se a tabela tem dados e se a política de leitura pública está ativa.
