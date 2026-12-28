'use strict';

/** Error whose message is safe/useful to show the user (not a bug). */
class UserError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UserError';
    this.userFacing = true;
  }
}

const userError = (message) => new UserError(message);
const isUserError = (err) => Boolean(err?.userFacing);

module.exports = { UserError, userError, isUserError };
