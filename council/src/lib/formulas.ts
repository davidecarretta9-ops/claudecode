// I modelli scrivono le formule in modi diversi: qui diventano tutte `$$…$$`, l'unico che l'interfaccia legge.

/** Codice, da lasciare com'è. */
const CODE = /(^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\2[`~]*[ \t]*$|$(?![\s\S]))|(`+)[^`][\s\S]*?\3(?!`))/m;

export function formulas(text: string): string {
  if (!/\\[([]|\$/.test(text)) return text;
  let rest = text;
  let out = '';
  for (let m = CODE.exec(rest); m; m = CODE.exec(rest)) {
    out += convert(rest.slice(0, m.index)) + m[0];
    rest = rest.slice(m.index + m[0].length);
  }
  return out + convert(rest);
}

const inline = (_: string, f: string) => `$$${f.trim()}$$`;

const convert = (s: string) =>
  s
    .replace(/^([ \t]*)\\\[([\s\S]+?)\\\][ \t]*$/gm, (_, pad: string, f: string) => `${pad}$$\n${pad}${f.trim()}\n${pad}$$`)
    .replace(/\\\[([\s\S]+?)\\\]/g, inline)
    .replace(/\\\((.+?)\\\)/g, inline)
    // Un dollaro solo: è una formula se ne ha l'aspetto e non è un prezzo.
    .replace(/(?<![\\$\w])\$(?![\s$])([^$\n]*[^\s$\\])\$(?![\d$])/g, (all, f: string) => (/[\\^_={}]|^[a-zA-Z]$/.test(f) ? inline(all, f) : all));
