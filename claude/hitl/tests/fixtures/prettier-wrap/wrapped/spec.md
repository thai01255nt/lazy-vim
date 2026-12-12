# Accounts

> capability: accounts | key: ACC | change: feat-x

## ADDED Requirements

### Requirement: FX-R1 Reset link

When a registered user asks to reset their password, the system SHALL send a single-use reset link to the account's
email. Quality: security (confidentiality) Fit: a security review finds no stored or logged reset link that could be
reused by anyone Rules: ACC-BR1

#### Scenario: FX-R1.S1 Known email receives a link

- GIVEN a registered user "ana@example.com"
- WHEN a reset is asked for "ana@example.com"
- THEN one email with a reset link is sent to "ana@example.com"

## MODIFIED Requirements

### Requirement: ACC-R2 Sign in

A registered user SHALL sign in with email and password. Changed: the lock now lasts 15 minutes instead of 5, because
the security review asked for a longer lock after attacks

#### Scenario: ACC-R2.S1 Lock after five failures

- GIVEN five failed attempts for "ana@example.com"
- WHEN a sixth attempt is made with the right password
- THEN the attempt is refused

## REMOVED Requirements

### Requirement: ACC-R3 Security questions

Reason: security questions are replaced by the email reset link, which the security review found much harder to guess or
to look up for an attacker who knows the user
