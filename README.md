# Meu espaço — versão para publicação (GitHub Pages ou Cloudflare Pages)

Esta é a versão completa e funcional do site, preparada para hospedagem
gratuita no **GitHub Pages** ou no **Cloudflare Pages**. Ela preserva o
design, as animações, a responsividade e todas as funcionalidades:

- Tela de perfis estilo Netflix (**Edinaldo** e **Sofia**), com fotozinha
  editável e botão **+ Novo perfil** bem visível para criar outros perfis
  (com nome e foto opcional), cada um com informações separadas;
- Tela inicial com o raiozinho, fundo e fotos das opções editáveis;
- **Dashboard financeiro** com gráfico geral logo no início (sem aba de
  Estatísticas), movimentações, cofrinho, metas, planejamento e
  configurações;
- **Anotações** estilo Notion, com botão **← Voltar** bem visível, páginas,
  subpáginas, editor de blocos, bancos de dados, tarefas, temas e backup;
- **Estudos**: Matérias, Idiomas (calendário de sessões) e Rotina;
- **Biblioteca** com capas enviadas do aparelho e progresso por **capítulos**.

## ⚠️ Leia antes de publicar: privacidade e onde ficam os dados

1. **Este ZIP começa zerado, de propósito.** Ele **não contém** nenhuma
   informação real do Edinaldo ou da Sofia (nem movimentações, anotações,
   livros, fotos de perfil, capas ou fundo). Só existem os dois perfis,
   vazios. Os dados atuais continuam no site do Muse e **não são
   transferidos automaticamente** para esta versão.
2. **Arquivo público pode ser baixado por qualquer pessoa.** Num repositório
   público do GitHub, qualquer pessoa pode baixar os arquivos do site — não
   é só quem tem o link. Por isso nenhum dado pessoal vai dentro dos
   arquivos. O que você digitar depois de publicado **não** vai para o
   repositório: fica guardado só no navegador (veja o item 3).
3. **Sem servidor, os dados ficam só naquele aparelho e navegador.** Esta
   versão não tem backend nem banco de dados na internet. Tudo é salvo no
   armazenamento local do navegador (IndexedDB, com reserva em
   localStorage). Na prática:
   - Celular e computador **não sincronizam**: cada aparelho tem os seus
     dados. O Edinaldo no celular dele e a Sofia no dela veem informações
     diferentes, mesmo abrindo o mesmo link.
   - Se limpar os dados do navegador, usar aba anônima ou trocar de
     aparelho/navegador, as informações daquela cópia se perdem.
   - Atualizar os arquivos do site **não apaga** os dados, desde que o
     endereço continue o mesmo.
4. **Perfil não é senha.** Quem abrir o link pode entrar em qualquer perfil
   ou criar um novo pelo **+**. Os perfis servem para organizar as
   informações de cada pessoa naquele aparelho, não para proteger acesso.
   Não guarde aqui nada que precise de sigilo de verdade.

## Estrutura dos arquivos

```text
index.html                  ← página principal (na raiz, como deve ser)
css/
  app.css                   ← todo o visual (Tailwind compilado)
js/
  app.js                    ← todo o funcionamento do site
assets/
  fundo-padrao.webp         ← imagem de fundo padrão da tela inicial
  icon.png / icon.webp      ← ícone do site
  apple-touch-icon.png      ← ícone para a tela inicial do iPhone
  fonts/
    anton.woff2             ← fonte dos títulos gigantes
    caveat.woff2            ← fonte manuscrita dos rabiscos
    sora-latin.woff2        ← fonte dos textos
    sora-latin-ext.woff2    ← idem (acentos estendidos)
manifest.webmanifest        ← permite "instalar" o site como app
robots.txt                  ← pede para buscadores não indexarem
.nojekyll                   ← necessário para o GitHub Pages servir tudo
_headers                    ← cabeçalhos de segurança (Cloudflare Pages)
README.md                   ← este arquivo
LICENCAS.md                 ← licenças das bibliotecas e fontes usadas
```

Todos os caminhos são relativos (`css/app.css`, `js/app.js`,
`assets/...`), então o site funciona na raiz do domínio, em subpasta de
repositório (`usuario.github.io/nome-do-repositorio/`) e até abrindo o
`index.html` direto do aparelho, sem servidor.

## Testar no seu aparelho antes de publicar

1. Descompacte o ZIP.
2. Abra o arquivo `index.html` no navegador (dois toques/cliques).
3. Escolha um perfil, cadastre algo em cada área, feche e abra de novo:
   continua salvo naquele navegador.

## Publicar grátis no GitHub Pages

1. Crie uma conta em <https://github.com> (se ainda não tiver).
2. Clique em **New repository**, dê um nome (ex.: `meu-espaco`), deixe
   **Public** e clique em **Create repository**.
   - Lembrete: repositório público = qualquer pessoa pode ver e baixar os
     arquivos. Como este ZIP não tem dados pessoais, tudo bem.
3. Na página do repositório, clique em **uploading an existing file**
   (ou **Add file → Upload files**).
4. Arraste **o conteúdo** da pasta descompactada — `index.html`, `css/`,
   `js/`, `assets/` e os demais arquivos — **não** a pasta inteira nem o
   ZIP. O `index.html` precisa ficar na raiz do repositório.
5. Clique em **Commit changes**.
6. Vá em **Settings → Pages**. Em **Build and deployment**, escolha
   **Deploy from a branch**, branch `main`, pasta `/ (root)` e **Save**.
7. Espere 1–2 minutos e recarregue a página de configurações: aparece o
   endereço publicado, algo como
   `https://seu-usuario.github.io/meu-espaco/`. É esse link para abrir no
   celular e mandar para a Sofia.

**Para atualizar depois:** repita o passo 3–5 enviando os arquivos novos
por cima (o GitHub substitui os de mesmo nome). Se o navegador mostrar a
versão antiga, feche e abra de novo ou force a atualização
(Ctrl+F5 no computador). Os dados salvos no navegador continuam lá.

## Publicar grátis no Cloudflare Pages

1. Crie uma conta em <https://dash.cloudflare.com>.
2. No menu, abra **Workers & Pages** e clique em **Create**.
3. Escolha a aba **Pages** e a opção de **enviar arquivos**
   (**Upload assets**).
4. Dê um nome ao projeto (ex.: `meu-espaco`) e envie **o ZIP**
   `site-edinaldo.zip` (o Cloudflare descompacta sozinho; o `index.html`
   já está na raiz do ZIP).
5. Clique em **Deploy site**. Ao terminar, o endereço fica algo como
   `https://meu-espaco.pages.dev`.

**Para atualizar depois:** abra o projeto em **Workers & Pages**, crie uma
nova implantação (**Create new deployment**) e envie o ZIP novo. Os dados
salvos no navegador continuam lá, desde que o endereço seja o mesmo.

## O que dependia de backend e como ficou

No site original, tudo passava por um servidor com banco de dados SQLite e
armazenamento de arquivos. Na versão estática, essa camada foi substituída
por armazenamento local no navegador, **sem remover nem simplificar
nenhuma funcionalidade**:

| No site original (servidor) | Nesta versão (sem servidor) |
|---|---|
| Banco SQLite com perfis, finanças, anotações, estudos, rotina e livros | Mesmo modelo de dados guardado em IndexedDB no navegador |
| Fotos/capas/anexos em armazenamento de arquivos do servidor | Arquivos guardados no IndexedDB do navegador |
| Perfil ativo lembrado no servidor | Perfil ativo lembrado no navegador |
| Ações do servidor (salvar, excluir, duplicar, importar backup…) | Mesmas ações executadas localmente, com as mesmas regras |

Não há APIs externas nem rastreamento: fontes, imagens e ícones vão dentro
do ZIP. Os únicos conteúdos de fora são os que **você** colocar nas
anotações (vídeo do YouTube/Vimeo ou imagem por URL), que carregam do site
de origem quando a página é aberta.

## Backup dos dados desta versão

Como os dados vivem no navegador, vale exportar de vez em quando usando os
botões que já existem no site:

- **Dashboard:** exporta as movimentações em CSV (Configurações).
- **Anotações:** exporta backup JSON e Markdown (Configurações das
  Anotações) — o JSON pode ser importado de volta em outro aparelho.
- **Biblioteca:** exporta a biblioteca em CSV ou JSON.

Não existe um botão único de "backup de tudo": finanças, estudos e livros
não têm importação. Trate esta versão como uma cópia por aparelho — a
cópia que mantém as informações atuais do Edinaldo e da Sofia é a do site
no Muse.

## Problemas comuns

- **Página em branco ou sem visual:** confira se o `index.html` ficou na
  raiz (e não dentro de uma pasta a mais) e se as pastas `css/`, `js/` e
  `assets/` foram enviadas junto.
- **Mudanças não aparecem:** espere 1–2 minutos após publicar e force a
  atualização da página (Ctrl+F5 ou fechar/abrir o navegador).
- **Dados "sumiram":** você provavelmente abriu em outro
  aparelho/navegador, em aba anônima, ou limpou os dados do navegador.
  Cada cópia guarda os próprios dados.
- **Foto não salva:** o navegador pode estar com o armazenamento cheio ou
  bloqueado (ex.: aba anônima). Tente uma foto menor ou o navegador normal.
