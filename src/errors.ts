/** Erros "do cliente": a API traduz-os em 404/400 em vez de 502 (que é reservado a falhas a montante, nas exchanges). */
export class NotFoundError extends Error {}
export class BadRequestError extends Error {}
