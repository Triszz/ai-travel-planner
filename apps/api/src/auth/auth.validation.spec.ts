import { describe, expect, it } from 'vitest';

import { ProblemDetailsException } from '../common/http/problem-details.exception.js';
import { parseLoginBody, parseRegisterBody } from './auth.validation.js';

const validRegister = {
  email: 'linh@example.com',
  password: 'correct-horse',
  displayName: 'Linh',
};

function expectInvalidBody(action: () => unknown) {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(ProblemDetailsException);
    expect(error).toMatchObject({
      status: 400,
      type: 'invalid-request-body',
      code: 'INVALID_REQUEST_BODY',
    });

    return;
  }

  expect.fail('Expected a 400 invalid-request-body problem');
}

describe('parseRegisterBody', () => {
  it('REGV-01: returns the three fields of a valid body', () => {
    expect(parseRegisterBody(validRegister)).toEqual(validRegister);
  });

  it('REGV-02: trims and lower-cases the email', () => {
    expect(
      parseRegisterBody({ ...validRegister, email: '  Linh@Example.COM ' })
        .email,
    ).toBe('linh@example.com');
  });

  it('REGV-03: trims the display name', () => {
    expect(
      parseRegisterBody({ ...validRegister, displayName: '  Linh  ' })
        .displayName,
    ).toBe('Linh');
  });

  it('REGV-04: does not trim the password', () => {
    expect(
      parseRegisterBody({ ...validRegister, password: '  spaces-count  ' })
        .password,
    ).toBe('  spaces-count  ');
  });

  it('REGV-05: ignores unknown fields and never returns them', () => {
    const parsed = parseRegisterBody({
      ...validRegister,
      id: 'attacker-chosen',
      role: 'admin',
    });

    expect(Object.keys(parsed).sort()).toEqual([
      'displayName',
      'email',
      'password',
    ]);
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['a string', 'text'],
    ['a number', 42],
    ['an array', [validRegister]],
  ])('REGV-06: rejects a body that is %s', (_name, body) => {
    expectInvalidBody(() => parseRegisterBody(body));
  });

  it.each([
    ['missing', undefined],
    ['a number', 42],
    ['an empty string', ''],
    ['blank', '   '],
    ['without @', 'linh.example.com'],
    ['without a domain', 'linh@'],
    ['without a local part', '@example.com'],
    ['with a space inside', 'li nh@example.com'],
    ['with two @', 'a@b@example.com'],
    ['longer than 254 characters', `${'a'.repeat(250)}@example.com`],
  ])('REGV-07: rejects an email that is %s', (_name, email) => {
    expectInvalidBody(() => parseRegisterBody({ ...validRegister, email }));
  });

  it.each([
    ['missing', undefined],
    ['a number', 12345678],
    ['empty', ''],
    ['7 characters', 'abcdefg'],
    ['129 characters', 'a'.repeat(129)],
  ])('REGV-08: rejects a password that is %s', (_name, password) => {
    expectInvalidBody(() => parseRegisterBody({ ...validRegister, password }));
  });

  it.each([
    ['8 characters', 'a'.repeat(8)],
    ['128 characters', 'a'.repeat(128)],
  ])('REGV-09: accepts a password that is %s', (_name, password) => {
    expect(parseRegisterBody({ ...validRegister, password }).password).toBe(
      password,
    );
  });

  it.each([
    ['missing', undefined],
    ['a number', 7],
    ['empty', ''],
    ['blank', '    '],
    ['51 characters', 'a'.repeat(51)],
  ])('REGV-10: rejects a display name that is %s', (_name, displayName) => {
    expectInvalidBody(() =>
      parseRegisterBody({ ...validRegister, displayName }),
    );
  });

  it('REGV-11: accepts a display name of exactly 50 characters', () => {
    const displayName = 'a'.repeat(50);

    expect(
      parseRegisterBody({ ...validRegister, displayName }).displayName,
    ).toBe(displayName);
  });
});

describe('parseLoginBody', () => {
  it('LOGV-01: returns a normalised email and the password as sent', () => {
    expect(
      parseLoginBody({ email: ' Linh@Example.com ', password: ' pw ' }),
    ).toEqual({ email: 'linh@example.com', password: ' pw ' });
  });

  it('LOGV-02: does not check the email format (an unknown address is a 401, not a 400)', () => {
    expect(
      parseLoginBody({ email: 'not-an-email', password: 'whatever' }).email,
    ).toBe('not-an-email');
  });

  it.each([
    ['null', null],
    ['an array', []],
    ['a string', 'text'],
  ])('LOGV-03: rejects a body that is %s', (_name, body) => {
    expectInvalidBody(() => parseLoginBody(body));
  });

  it.each([
    ['missing', undefined],
    ['a number', 1],
    ['empty', ''],
    ['blank', '   '],
    ['longer than 254 characters', 'a'.repeat(255)],
  ])('LOGV-04: rejects an email that is %s', (_name, email) => {
    expectInvalidBody(() => parseLoginBody({ email, password: 'pw' }));
  });

  it.each([
    ['missing', undefined],
    ['a number', 1],
    ['empty', ''],
    ['129 characters', 'a'.repeat(129)],
  ])('LOGV-05: rejects a password that is %s', (_name, password) => {
    expectInvalidBody(() => parseLoginBody({ email: 'a@b.co', password }));
  });

  it('LOGV-06: accepts a short password (no length minimum on login)', () => {
    expect(parseLoginBody({ email: 'a@b.co', password: 'x' }).password).toBe(
      'x',
    );
  });
});
