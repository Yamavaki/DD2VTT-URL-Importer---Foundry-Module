# DD2VTT URL Importer (módulo do Foundry VTT)

Importa mapas do Dungeondraft (`.dd2vtt` / `.uvtt`) para o Foundry VTT V14 usando uma **URL externa** para a imagem do mapa (Imgur, Google Drive, Biblioteca de Assets da Forge...), para não ocupar espaço no servidor. Reescala a grade sozinho.

## O que faz
- **Mapas do Atlas (`.atlasvtt`)**: um arquivo só com todos os andares, as imagens, paredes, portas (com a moldura), janelas, luzes e escadas. As luzes vêm com a animação marcada no Atlas (tocha, chama, fadas…). O módulo envia as imagens para o servidor do Foundry (pasta `atlas/<mapa>/`, ou a Biblioteca de Assets na Forge), preenche os andares e cria as escadas. Não precisa de Imgur.
  - **Atualizar a cena**: importando de novo o mesmo mapa, dá para atualizar a cena que já existe em vez de criar outra. Troca as imagens e tudo o que veio do Atlas (paredes, portas, janelas, luzes, sons e escadas); tokens, notas, desenhos, tiles e configurações ficam. As portas que não mudaram de lugar mantêm o estado (opção).
  - **Portas trancadas e secretas** e o **som de cada porta** vêm do Atlas (ou pelo material: madeira, pedra, metal).
  - **Sons ambiente** de fogo, água e vento, cada um no andar dele. Os arquivos ficam nas configurações do módulo (os padrões vêm junto, feitos para o módulo em `tools/gerar-sons.py`); dá para desligar cada tipo e mudar o volume na importação.
  - O `.atlasvtt` vem compactado (zip com as imagens soltas): cerca de 30% menor que a versão com as imagens dentro do JSON. O módulo lê os dois.
- Paredes, portas, janelas e luzes do `.dd2vtt`; portas e janelas animadas com artes escolhidas numa galeria (pasta de artes configurável).
- Vários andares (Scene Levels do V14): um export por andar, visão entre andares e iluminação global.
- Gerenciador **Andares**: nomes, imagens, chão/teto, quem vê quem, escadas e elevadores (região "Change Level") desenhados por quadrados.
- Andar de cima que some (fade) quando o token passa embaixo ou o mouse passa por cima.
- Ferramentas **Estilo de portas** e **Luzes da cena**.
- **Sistemas**: a medida da grade segue o sistema do mundo. Nauren: 1 quadrado = 1 m (andar de 3 m). D&D 5e: 1 quadrado = 5 pés (andar de 10 pés), ou 1,5 m (andar de 3 m) com a opção de unidades métricas do dnd5e ligada. Um `.atlasvtt` exportado para outro sistema usa a medida deste mundo (as artes são feitas para 5 pés por quadrado, então o mapa serve nos dois); dá para mudar em "Cada quadrado vale".

Feito para usar junto com o mod do Dungeondraft **Exportar para Foundry (Nauren)**, que grava no `.dd2vtt` o nome do andar, a moldura de cada porta e as paredes "Allow Light".

## Instalar
No Foundry: **Configuração → Módulos complementares → Instalar módulo**, e cole no campo **URL do manifesto** (embaixo):

```
https://raw.githubusercontent.com/Yamavaki/DD2VTT-URL-Importer---Foundry-Module/main/module.json
```

(O link do repositório, terminado em `.git`, não serve: o Foundry precisa do link do `module.json`.)

Manual: descompacte `dist/dd2vtt-url-importer.zip` em `Data/modules/dd2vtt-url-importer` e ative no mundo.

## Publicar uma versão nova
1. Suba o `version` no `module.json`.
2. Rode `./build.sh` (gera `dist/dd2vtt-url-importer.zip`).
3. Faça o commit e o push. O Foundry vê a versão nova pelo manifesto e oferece atualizar.

## Testes
A lista do que conferir a cada versão está em `TESTES.md`.
