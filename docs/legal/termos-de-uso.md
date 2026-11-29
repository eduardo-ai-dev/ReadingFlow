# Termos de Uso — ReadingFlow (Versão 1.1)

**Última atualização:** 29/11/2026

## 1. Sobre o serviço

O **ReadingFlow** é uma aplicação individual e privada de organização de biblioteca pessoal (livros físicos, e-books e audiobooks), operada em ambiente restrito para convidados autorizados pelo administrador via **Cloudflare Access**. Não há rede social, feed público nem comercialização de livros.

## 2. Idade mínima e elegibilidade

Ao utilizar o serviço, você declara ter pelo menos **16 anos de idade** (conforme LGPD, art. 14, e Lei nº 15.211/2025 — ECA Digital). O acesso é concedido e gerenciado exclusivamente por convite na lista de e-mails autorizados (`allowed_emails` + política Zero Trust).

## 3. Conteúdo do usuário, capas e portabilidade

- Todo o acervo, histórico de leitura, avaliações, capas enviadas e anotações inseridos pertencem a você e permanecem privados na sua conta.
- Você concede ao ReadingFlow apenas a licença técnica estritamente necessária para armazenar, processar e exibir seus dados para você mesmo.
- Uploads e importações de capa por link respeitam cotas técnicas de proteção do banco compartilhado (WebP ≤ 100 KB por capa; até 300 capas ou 30 MB por conta).
- A exportação integral dos seus dados em **JSON** e **CSV** está disponível a qualquer momento em `/configuracoes`, sem bloqueios.

## 4. Metadados de terceiros e áudios ambiente

- Dados bibliográficos e miniaturas de capas podem ser obtidos de fontes externas (**BrasilAPI**, **Google Books**, **Open Library** e **Hardcover**). Os direitos sobre capas e sinopses pertencem aos respectivos titulares e editoras.
- As faixas de som ambiente do Canto de Foco utilizam gravações licenciadas sob Domínio Público, CC0, CC BY 4.0 e CC BY-SA 3.0/4.0, com atribuição visível na interface (`/ajuda` e `/leitura/foco`) e documentada em `public/audio/ambient/CREDITS.md`.

## 5. Uso aceitável e limites técnicos

Para preservar a estabilidade da instância pessoal no plano gratuito da Cloudflare, aplicam-se limites técnicos contra automação abusiva (consultas por minuto, tamanho de upload e cota de capas por conta).

## 6. Encerramento de conta e retenção

Você pode excluir sua conta e todos os seus dados a qualquer momento em `/configuracoes`, com remoção imediata na aplicação (`d1.batch()`) e expiração dos pontos de restauração internos (**Cloudflare D1 Time Travel**) em até **7 dias**.
