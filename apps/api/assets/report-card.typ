// A report card, made by `pdf.rs`. Everything it shows comes from /data.json, already in the language
// asked: names are data here, never markup. The look follows the panel's printed card.
#let d = json("/data.json")

#set document(title: d.title, date: none)
#set page(paper: "a4", margin: (x: 1.6cm, y: 1.5cm))
#set text(font: ("Noto Sans", "Noto Sans Devanagari"), size: 10pt, lang: d.lang)
#set par(leading: 0.6em)

#align(center)[
  #if d.logo [
    #image("/logo.png", height: 1.7cm)
    #v(0.2em)
  ]
  #text(size: 15pt, weight: "bold", d.school)
  #v(-0.4em)
  #text(size: 11pt, weight: "bold", d.title)
  #v(-0.4em)
  #text(d.of)
]

#v(0.6em)
#text(weight: "bold", d.student) · #d.ids
#v(0.4em)

#table(
  columns: (1.6fr,) + (1fr,) * (d.head.len() - 1),
  stroke: 0.5pt + black,
  inset: (x: 5pt, y: 4pt),
  align: left + horizon,
  table.header(..d.head.map(h => text(weight: "bold", h))),
  ..d.rows.flatten().map(c => {
    c.main
    if c.small != "" {
      linebreak()
      text(size: 8pt, c.small)
    }
  }),
)

#v(0.4em)
#text(weight: "bold", d.total)

#text(size: 8pt, d.legend)

#if d.remark != "" [
  #d.remark
]

#v(2.5em)
#align(center, text(size: 8pt, d.signatures))
