// For the input "pattern" attribute. Keep in step with server/utils/validate.js
export const EMAIL_PATTERN = '[^\\s@]+@[^\\s@.]+(\\.[^\\s@.]+)+';
export const EMAIL_HINT = 'Enter a full email address, like you@example.com';

export const PHONE_PATTERN = '(\\+91[ \\-]?)?\\d{10}';
export const PHONE_HINT = 'Enter a 10-digit phone number';

export const PASSWORD_PATTERN = '(?=.*[A-Za-z])(?=.*\\d)(?=.*[^A-Za-z0-9\\s]).{8,}';
export const PASSWORD_HINT = 'At least 8 characters, with a letter, a number and a special character';
