import { beforeEach, describe, expect, it, vi } from "vitest";

const cookieJar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      cookieJar.has(name) ? { value: cookieJar.get(name)! } : undefined,
    set: (name: string, value: string) => cookieJar.set(name, value),
    delete: (name: string) => cookieJar.delete(name),
  }),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

import { signUpAction } from "@/features/auth/actions";
import {
  addBookToLibraryAction,
  updateBookMetadataAction,
} from "@/features/catalog/actions";
import { getBookDetailById } from "@/features/catalog/queries";
import { removeLibraryItemAction } from "@/features/shelves/actions";
import {
  createUserRepository,
  ormFindUserByEmail,
} from "@/server/db/orm-repository";

async function createTestUserRepo() {
  const email = `crud-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@teste.local`;
  const signup = await signUpAction({
    displayName: "Leitor CRUD",
    email,
    password: "SenhaForte!2026",
    acceptTerms: true,
    confirmMinimumAge16: true,
  });
  expect(signup.ok).toBe(true);
  const user = await ormFindUserByEmail(email);
  expect(user).not.toBeNull();
  return createUserRepository(user!.id);
}

describe("Integridade do CRUD de catálogo, lista de desejos e remoção de exemplar", () => {
  beforeEach(() => {
    cookieJar.clear();
  });

  it("salva targetPrice ao adicionar diretamente na lista de desejos sem criar exemplar", async () => {
    const repo = await createTestUserRepo();

    const res = await addBookToLibraryAction({
      title: "O Tempo e o Vento",
      primaryAuthor: "Erico Verissimo",
      format: "hardcover",
      pages: 640,
      targetPrice: 89.9,
      store: "Livraria Cultura",
      addToWishlistOnly: true,
      skipAutoCover: true,
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.wishlistItemId).toBeTruthy();
    expect(res.itemId).toBeUndefined();

    const wishlist = await repo.getWishlist();
    const wish = wishlist.find((w) => w.id === res.wishlistItemId);
    expect(wish).toBeDefined();
    expect(wish?.targetPrice).toBe(89.9);
    expect(await repo.getLibraryItems()).toHaveLength(0);
  });

  it("bloqueia duplicidade sem forceDuplicateCopy, sincroniza progressTotal ao editar páginas e limpa libraryItemId ao remover exemplar", async () => {
    const repo = await createTestUserRepo();

    const first = await addBookToLibraryAction({
      title: "Memórias Póstumas de Brás Cubas",
      primaryAuthor: "Machado de Assis",
      format: "paperback",
      pages: 300,
      startReadingImmediately: true,
      skipAutoCover: true,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    // Tentativa duplicada sem forceDuplicateCopy retorna aviso e não duplica item
    const dup = await addBookToLibraryAction({
      title: "Memórias Póstumas de Brás Cubas",
      primaryAuthor: "Machado de Assis",
      format: "paperback",
      pages: 300,
      skipAutoCover: true,
    });
    expect(dup.ok).toBe(false);
    if (!dup.ok) {
      expect(dup.duplicateWarning?.existingWorkId).toBe(first.workId);
    }
    expect(await repo.getLibraryItems()).toHaveLength(1);

    // Segunda obra para testar validação de vínculo workId/editionId
    const second = await addBookToLibraryAction({
      title: "Quincas Borba",
      primaryAuthor: "Machado de Assis",
      format: "paperback",
      pages: 280,
      skipAutoCover: true,
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;

    // Rejeita edição trocada entre obras diferentes
    const mismatched = await updateBookMetadataAction({
      workId: first.workId,
      editionId: second.editionId,
      title: "Título Cruzado",
      primaryAuthor: "Machado de Assis",
      format: "paperback",
      pages: 200,
    });
    expect(mismatched.ok).toBe(false);

    // Simula leitura avançada na página 250 no D1 e atualiza total da edição para 220 páginas
    const readingsBefore = await repo.getReadings();
    const activeReading = readingsBefore.find(
      (r) => r.workId === first.workId
    )!;
    await repo.updateReading(activeReading.id, { progressValue: 250 });

    const updated = await updateBookMetadataAction({
      workId: first.workId,
      editionId: first.editionId,
      itemId: first.itemId,
      title: "Memórias Póstumas de Brás Cubas (Ed. Revisada)",
      primaryAuthor: "Machado de Assis",
      format: "hardcover",
      pages: 220,
    });
    expect(updated.ok).toBe(true);

    const detail = await getBookDetailById(first.workId);
    expect(detail?.work.title).toBe(
      "Memórias Póstumas de Brás Cubas (Ed. Revisada)"
    );
    const updatedReading = detail?.readings.find(
      (r) => r.id === activeReading.id
    );
    expect(updatedReading?.progressTotal).toBe(220);
    expect(updatedReading?.progressValue).toBe(220);

    // Remover exemplar preserva histórico de leitura mas zera libraryItemId órfão no D1
    expect(updatedReading?.libraryItemId).toBe(first.itemId);
    const removed = await removeLibraryItemAction({ itemId: first.itemId! });
    expect(removed.ok).toBe(true);
    expect(
      (await repo.getLibraryItems()).find((i) => i.id === first.itemId)
    ).toBeUndefined();
    const readingAfterRemove = (await repo.getReadings()).find(
      (r) => r.id === activeReading.id
    );
    expect(readingAfterRemove).toBeDefined();
    expect(readingAfterRemove?.libraryItemId).toBeUndefined();
  });
});
