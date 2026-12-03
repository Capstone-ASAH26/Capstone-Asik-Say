import Joi from 'joi';
import { notFound, validationError } from './errors.js';

const messages = {
  'any.required': '{{#label}} wajib diisi.',
  'any.only': '{{#label}} tidak sesuai pilihan.',
  'string.base': '{{#label}} harus berupa teks.',
  'string.empty': '{{#label}} wajib diisi.',
  'string.min': '{{#label}} minimal {{#limit}} karakter.',
  'string.max': '{{#label}} maksimal {{#limit}} karakter.',
  'string.pattern.base': 'Format {{#label}} tidak sesuai.',
  'string.uri': '{{#label}} harus berupa alamat URL.',
  'string.guid': 'Format {{#label}} tidak sesuai.',
  'number.base': '{{#label}} harus berupa angka.',
  'number.integer': '{{#label}} harus angka bulat.',
  'number.min': '{{#label}} minimal {{#limit}}.',
  'number.max': '{{#label}} maksimal {{#limit}}.',
  'number.unsafe': '{{#label}} terlalu besar.',
  'boolean.base': '{{#label}} harus true atau false.',
  'date.base': '{{#label}} harus berupa tanggal.',
  'date.format': '{{#label}} harus berformat YYYY-MM-DD.',
  'array.base': '{{#label}} harus berupa daftar.',
  'array.min': '{{#label}} minimal {{#limit}} baris.',
  'array.max': '{{#label}} maksimal {{#limit}} baris.',
  'array.unique': '{{#label}} tidak boleh ditulis dua kali.',
  'object.base': 'Isi request harus berupa objek JSON.',
  'object.unknown': '{{#label}} tidak bisa diisi di sini.',
  'object.min': 'Tidak ada data yang diubah.',
};

const fieldName = (path) =>
  path.reduce((name, part) => (typeof part === 'number' ? `${name}[${part}]` : name ? `${name}.${part}` : part), '');

export function check(schema, value) {
  const { error, value: clean } = schema.validate(value ?? {}, {
    abortEarly: false,
    messages,
    errors: { wrap: { label: false } },
  });
  if (error) {
    throw validationError(error.details.map((d) => ({ field: fieldName(d.path), message: d.message })));
  }
  return clean;
}

export function idParam(req, name = 'id') {
  const raw = req.params[name];
  if (!/^[1-9][0-9]{0,8}$/.test(raw)) throw notFound();
  return Number(raw);
}

export const dateOnly = Joi.string()
  .pattern(/^\d{4}-\d{2}-\d{2}$/)
  .custom((value, helpers) => {
    const date = new Date(`${value}T00:00:00Z`);
    return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value
      ? helpers.error('string.pattern.base')
      : value;
  })
  .messages({ 'string.pattern.base': '{{#label}} harus berformat YYYY-MM-DD.' });

export const pageQuery = {
  page: Joi.number().integer().min(1).default(1).label('Halaman'),
  limit: Joi.number().integer().min(1).max(100).default(20).label('Jumlah per halaman'),
};

export const pageMeta = ({ page, limit }, total) => ({ page, limit, total });
