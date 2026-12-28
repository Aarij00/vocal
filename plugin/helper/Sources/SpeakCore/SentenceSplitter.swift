import NaturalLanguage

/// Splits plain text into one segment per sentence or line.
public enum SentenceSplitter {
    public static func segments(in text: String) -> [Segment] {
        var segments: [Segment] = []
        let tokenizer = NLTokenizer(unit: .sentence)
        tokenizer.string = text
        tokenizer.enumerateTokens(in: text.startIndex..<text.endIndex) { range, _ in
            for line in text[range].split(whereSeparator: \.isNewline) {
                let words = line.trimmingCharacters(in: .whitespaces)
                guard words.contains(where: { $0.isLetter || $0.isNumber }),
                      let found = text.range(of: words, range: line.startIndex..<line.endIndex)
                else { continue }
                let offsets = NSRange(found, in: text)
                segments.append(Segment(
                    id: String(segments.count), text: words,
                    start: offsets.location, end: offsets.location + offsets.length
                ))
            }
            return true
        }
        return segments
    }
}
