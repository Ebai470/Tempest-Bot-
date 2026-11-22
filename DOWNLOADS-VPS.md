<!-- coderabbit-ai-generated:v1 -->

# Downloads do YouTube na VPS

O bot usa o executável yt-dlp para extrair metadados e descarregar. O FFmpeg e o ffprobe fazem a junção de vídeo e áudio e a conversão para MP3. O processo Node do bot indica o seu próprio executável como runtime JavaScript para o yt-dlp.

## Instalar ou atualizar

Na pasta do projeto, com o mesmo utilizador que corre o bot, confirma Node 22, Python 3.11 ou superior, e ffmpeg/ffprobe. Em Debian ou Ubuntu, usa os pacotes `ffmpeg` e `python3-venv` se faltarem. Instala o yt-dlp fora do Python do sistema:

```sh
node --version
python3 --version
ffmpeg -version
ffprobe -version
python3 -m venv .venv-ytdlp
.venv-ytdlp/bin/python -m pip install --upgrade -r requirements-ytdlp.txt
.venv-ytdlp/bin/yt-dlp --version
```

Usa o caminho absoluto de `.venv-ytdlp/bin/yt-dlp` em `YTDLP_BIN` no ambiente do serviço, ou acrescenta o diretório `.venv-ytdlp/bin` ao PATH do serviço. O ficheiro de dependências fixa a versão verificada e instala o extra `default`, que inclui os componentes EJS. Para atualizar no futuro, testa a nova versão e atualiza o pin. Um push ao GitHub não instala executáveis na VPS.

O bot usa `--ignore-config` nas chamadas do YouTube: configurações globais do yt-dlp, incluindo cookies ou clientes forçados, não são carregadas nesse fluxo. Os downloads de outros serviços continuam a usar o seu próprio fluxo.

## Cookies opcionais

Fornece um ficheiro de cookies em formato Netscape, usando uma conta autorizada a ver o conteúdo. Guarda o ficheiro fora do checkout, legível pelo utilizador do bot e com permissões restritas (por exemplo, `chmod 600 /caminho/privado/cookies.txt`), e define `YTDLP_COOKIE_FILE` com esse caminho no ambiente do serviço. O bot também reconhece `YT_COOKIES` de instalações antigas e, sem configuração, procura `cookies.txt` na pasta de trabalho. Nunca anexes o ficheiro a uma issue, PR ou mensagem.

Pedidos normais começam sem cookies. Um pedido de login, idade ou verificação que peça login pode originar uma única tentativa com cookies. Erros como 429, vídeo privado ou removido não são tratados como pedido para fornecer cookies. A conta usada conserva as próprias restrições; o bot não pode garantir acesso nem disponibilidade quando o YouTube bloqueia os pedidos.

## Reiniciar e verificar

Reinicia com o gestor já usado na VPS, por exemplo `sudo systemctl restart NOME_DA_UNIDADE` ou `pm2 restart NOME_DO_PROCESSO --update-env`, conforme a instalação. Se o bot correr no terminal, para o processo atual e volta a executar `npm start` na pasta do projeto com as variáveis carregadas. Confirma nos logs do processo que o bot arrancou e usa `!ytd` e `!yta` com um vídeo público autorizado. Testa também um vídeo que exija autenticação, se a conta tiver acesso, sem partilhar os cookies ou os logs desse teste publicamente.

Para executar os testes isolados do projeto: `node --test tests/youtube-download.test.js`.
