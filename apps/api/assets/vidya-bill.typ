// Vidya's own bill to a school, made by `pdf.rs`. Everything it shows comes from /data.json, already in
// the language asked: names are data here, never markup. The look follows the fee receipt.
#let d = json("/data.json")

#set document(title: d.title, date: none)
#set page(paper: "a4", margin: (x: 2cm, y: 1.8cm))
#set text(font: ("Noto Sans", "Noto Sans Devanagari"), size: 10.5pt, lang: d.lang)
#set par(leading: 0.6em)

#text(size: 16pt, weight: "bold", "Vidya")
#linebreak()
#text(size: 13pt, weight: "bold", d.title)
#linebreak()
#text(size: 11pt, weight: if d.cancelled { "bold" } else { "regular" }, d.state)
#line(length: 100%, stroke: 0.5pt)

#grid(
  columns: (auto, 1fr),
  column-gutter: 1.2em,
  row-gutter: 0.7em,
  ..d.facts.map(f => (text(fill: luma(90), f.at(0)), text(weight: "bold", f.at(1)))).flatten(),
)

#v(0.8em)
#table(
  columns: (1fr, auto),
  stroke: (x, y) => (bottom: 0.5pt + black),
  inset: (x: 2pt, y: 6pt),
  align: (x, y) => if x == 1 { right + horizon } else { left + horizon },
  table.header(..d.head.map(h => text(weight: "bold", h))),
  ..d.lines.flatten(),
  text(weight: "bold", d.total.at(0)),
  text(size: 12pt, weight: "bold", d.total.at(1)),
)

#v(1em)
#text(size: 9pt, fill: luma(90), d.note)
