/** What the person is told. `status` is the answer of the route. */
export class NotPossible extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
