import { CATEGORY_KEYS } from './categories.js';
import {
    readAuthor,
    readCategories,
    writeAuthor,
    writeCategories
} from './gm.js';

let categories = readCategories(CATEGORY_KEYS);
let dataDir = '';

export function getAuthorInput() {
    return readAuthor();
}

export function setAuthorInput(value) {
    writeAuthor(value);
}

export function getCategories() {
    return CATEGORY_KEYS.filter(key => categories.includes(key));
}

export function setCategories(values) {
    categories = CATEGORY_KEYS.filter(key => values.includes(key));
    writeCategories(categories);
}

export function getDataDir() {
    return dataDir;
}

export function setDataDir(value) {
    dataDir = String(value || '');
}
