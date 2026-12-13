/**
 * E13e - which files hold the file definition (F and I specifications) of a WSU program. The T and M specifications
 * name a source member (columns 23 - 30); on the PC it is a file of that name, with any extension, in the folder of
 * the program. Pure: the caller lists the folder and reads the files.
 */
'use strict';
const Parser = require('./sfgrParser.js');

/** The member names a source asks for (none when it is not WSU). */
function members(text) {
  return Parser.parse(text).definitionMembers || [];
}

/** The file names of `names` that are one of the `wanted` members, leaving out `own` (the program itself). */
function matching(wanted, names, own) {
  const upper = wanted.map((m) => m.toUpperCase());
  return names.filter((n) => n !== own && upper.indexOf(n.replace(/\.[^.]*$/, '').toUpperCase()) >= 0).sort();
}

module.exports = { members, matching };
