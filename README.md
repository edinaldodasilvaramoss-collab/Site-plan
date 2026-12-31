# Meu espaço — versão publicada com sincronização online

Esta é a versão completa do site para hospedar fora do Muse (Netlify,
GitHub Pages ou Cloudflare Pages), **com os dados salvos num banco de dados
online** (Supabase). É isso que faz o Edinaldo e a Sofia verem as
alterações um do outro:

- Ela mexe no perfil dela no celular dela → ele abre o site e vê.
- Ele mexe no perfil dele → ela abre e vê.
- Vale para tudo: Dashboard financeiro, Anotações, Estudos, Livros, fotos
  de perfil, capas, fundo da tela inicial e perfis criados pelo **+ Novo
  perfil**.
- Cada perfil tem a sua própria linha no banco, então um não sobrescreve
  os dados do outro. O perfil aberto em cada aparelho é independente:
  trocar de perfil num aparelho não troca no outro.
- No canto inferior esquerdo aparece o estado da sincronização:
  **Sincronizado**, **Sincronizando…** ou o aviso de sem internet.
- Sem internet, dá para continuar usando: fica salvo no aparelho e envia
  sozinho quando a conexão voltar. Quando o outro aparelho altera algo, a
  tela atualiza sozinha em poucos segundos (esperando terminar de digitar,
  para não interromper).

O banco já foi criado e já começa com as informações atuais do espaço
(perfis Edinaldo e Sofia e os dados que já existiam). Nenhum dado pessoal
vai dentro dos arquivos deste ZIP — os dados vivem só no banco online.

## ⚠️ Privacidade: leia antes de compartilhar o link

1. **Perfil não é senha.** Quem tiver o link do site consegue entrar em
   qualquer perfil, ver e alterar tudo, e criar perfis novos. Mande o link
   só para quem deve usar o site (a Sofia) e não publique o link em lugar
   público.
2. A chave do banco que vai no código (`js/sync.js`) é a chave pública do
   Supabase, feita para ir no site — mas, com as regras atuais do banco,
   quem tiver o link/chave consegue ler e gravar os dados. É o preço de
   não ter login/senha. Não guarde aqui nada que precise de sigilo de
   verdade.
3. **Primeira abertura desta versão:** vale o que está no banco online. Se
   alguma coisa foi cadastrada só na versão antiga (aquela que salvava só
   no aparelho) naquele mesmo endereço, ela é substituída pelo conteúdo do
   banco na primeira abertura. Daí em diante, tudo sincroniza.
4. Atualizar os arquivos do site **não apaga** os dados: eles ficam no
   banco, não nos arquivos.

## Publicar / atualizar no Netlify (site privatplan)

1. Entre em <https://app.netlify.com> e abra o site **privatplan**.
2. Vá na aba **Deploys**.
3. Arraste o arquivo **`site-edinaldo.zip`** para a área de envio manual
   (**Drag and drop your site output folder here** — ela aceita o ZIP e
   descompacta sozinha; o `index.html` já está na raiz do ZIP).
4. Espere terminar (fica verde, **Published**) e abra
   <https://privatplan.netlify.app> para testar: escolha um perfil,
   cadastre algo, e confira o selo **Sincronizado** no canto. Depois abra
   no outro aparelho (ou mande a Sofia abrir) e veja a alteração lá.

O endereço continua o mesmo de sempre. Se o navegador mostrar a versão
antiga, feche e abra de novo ou force a atualização (Ctrl+F5 no
computador).

## Estrutura dos arquivos

```text
index.html                  ← página principal (na raiz, como deve ser)
css/
  app.css                   ← todo o visual (Tailwind compilado)
js/
  sync.js                   ← sincronização com o banco online (Supabase)
  app.js                    ← todo o funcionamento do site
assets/
  fundo-padrao.webp         ← imagem de fundo padrão da tela inicial
  icon.png / icon.webp      ← ícone do site
  apple-touch-icon.png      ← ícone para a tela inicial do iPhone
  fonts/                    ← fontes dos títulos, rabiscos e textos
manifest.webmanifest        ← permite "instalar" o site como app
robots.txt                  ← pede para buscadores não indexarem
.nojekyll                   ← necessário para o GitHub Pages servir tudo
_headers                    ← cabeçalhos de segurança (Netlify/Cloudflare)
README.md                   ← este arquivo
LICENCAS.md                 ← licenças das bibliotecas e fontes usadas
```

Todos os caminhos são relativos (`css/app.css`, `js/sync.js`,
`assets/...`), então o site funciona na raiz do domínio e em subpasta.

## Como a sincronização funciona (resumo técnico)

- Banco: Supabase, tabela `public.app_state` (`id`, `data` jsonb,
  `updated_at`). Linhas: `index` (lista de perfis) e `profile-<id>` (todos
  os dados e arquivos daquele perfil). A URL do projeto e a chave pública
  ficam em `js/sync.js`.
- Ao abrir, o site carrega o estado do banco antes de mostrar a tela. A
  cada alteração, salva no banco (com uma pequena espera para juntar
  alterações seguidas). A cada poucos segundos, confere se o outro
  aparelho alterou algo e atualiza a tela.
- O que fica no aparelho (IndexedDB/localStorage) é só cache para abrir
  rápido e funcionar sem internet — a fonte principal é o banco.
- Se o mesmo perfil for editado nos dois aparelhos ao mesmo tempo (sem
  internet, por exemplo), ao sincronizar as informações dos dois lados são
  juntadas; em item repetido, vale o deste aparelho. Perfis diferentes
  nunca se sobrescrevem.

## Backup

Além do banco online, continuam valendo as exportações que já existem no
site: Dashboard (CSV), Anotações (backup JSON/Markdown) e Biblioteca
(CSV/JSON).

## Problemas comuns

- **Página em branco ou sem visual:** confira se o `index.html` ficou na
  raiz do ZIP (e não dentro de uma pasta a mais) e se as pastas `css/`,
  `js/` e `assets/` foram junto.
- **Mudanças não aparecem:** espere 1–2 minutos após publicar e force a
  atualização da página (Ctrl+F5 ou fechar/abrir o navegador).
- **Selo "Sem internet":** o aparelho está sem conexão; o que for
  cadastrado fica salvo nele e envia quando a internet voltar. Confira se
  o selo volta para **Sincronizado**.
- **Foto não salva:** tente uma foto menor; fotos muito grandes demoram
  mais para enviar ao banco.
