import type { Metadata } from "next";
import { MarketingFooter } from "@/components/MarketingFooter";

export const metadata: Metadata = {
  title: "Termos de Uso — ReadingFlow",
};

export default function TermsPage() {
  return (
    <>
      <article className="mx-auto max-w-3xl px-6 pt-24 pb-16 sm:px-10">
        <p className="editorial-kicker">
          Versão 1.1 · Atualizado em 29/11/2026
        </p>
        <h1 className="mt-2 font-serif text-3xl font-semibold text-[var(--rf-text-heading)]">
          Termos de Uso do ReadingFlow
        </h1>
        <div className="prose-reading mt-6 space-y-6 text-sm leading-relaxed text-[var(--rf-text-secondary)]">
          <section>
            <h2 className="font-serif text-xl font-semibold text-[var(--rf-text-heading)]">
              1. Objeto e acesso privado
            </h2>
            <p className="mt-1.5">
              O ReadingFlow é uma aplicação pessoal e privada de organização de
              biblioteca digital (livros físicos, e-books e audiobooks), operada
              em ambiente fechado para convidados autorizados via{" "}
              <strong>Cloudflare Access</strong>, sem funcionalidades de rede
              social ou comercialização de livros.
            </p>
          </section>

          <section>
            <h2 className="font-serif text-xl font-semibold text-[var(--rf-text-heading)]">
              2. Idade mínima e elegibilidade
            </h2>
            <p className="mt-1.5">
              Ao utilizar o ReadingFlow, a pessoa usuária declara possuir ao
              menos 16 anos completos, em conformidade com a LGPD (Lei nº
              13.709/2018) e o Estatuto Digital da Criança e do Adolescente (Lei
              nº 15.211/2025). O acesso pode ser concedido ou revogado pelo
              administrador do ambiente por meio da lista de e-mails
              autorizados.
            </p>
          </section>

          <section>
            <h2 className="font-serif text-xl font-semibold text-[var(--rf-text-heading)]">
              3. Titularidade, capas enviadas e portabilidade
            </h2>
            <p className="mt-1.5">
              Todas as notas, avaliações, registros de posse, leituras, metas e
              capas enviadas pertencem exclusivamente a você e permanecem
              isolados na sua conta. Para preservar a estabilidade do banco
              compartilhado (Cloudflare D1), uploads de capa respeitam limites
              técnicos (WebP ≤ 100 KB por capa, até 300 capas ou 30 MB por
              conta). Você pode exportar todo o seu acervo em JSON ou CSV a
              qualquer momento em Configurações, bem como excluir
              definitivamente sua conta.
            </p>
          </section>

          <section>
            <h2 className="font-serif text-xl font-semibold text-[var(--rf-text-heading)]">
              4. Fontes externas de metadados e áudios ambiente
            </h2>
            <p className="mt-1.5">
              Dados bibliográficos e miniaturas de capas consultados por busca
              ou ISBN podem vir da <strong>BrasilAPI (CBL)</strong>,{" "}
              <strong>Google Books</strong>, <strong>Open Library</strong> ou{" "}
              <strong>Hardcover</strong>, respeitando os termos e cotas de cada
              provedor. As faixas de som ambiente do Canto de Foco utilizam
              gravações em domínio público, CC0, CC BY 4.0 e CC BY-SA 3.0/4.0,
              com atribuição completa disponível na página de Ajuda e no mixer
              do Canto de Foco.
            </p>
          </section>

          <section>
            <h2 className="font-serif text-xl font-semibold text-[var(--rf-text-heading)]">
              5. Disponibilidade e exclusão
            </h2>
            <p className="mt-1.5">
              Por se tratar de um projeto pessoal para uso entre amigos, o
              serviço é oferecido no melhor esforço, recomendando-se que você
              baixe periodicamente um backup JSON do seu acervo. Ao excluir sua
              conta, os dados ativos são apagados imediatamente e eventuais
              pontos de restauração internos (Cloudflare D1 Time Travel) expiram
              em até 7 dias.
            </p>
          </section>
        </div>
      </article>
      <MarketingFooter />
    </>
  );
}
