import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';
import 'package:flutter_math_fork/flutter_math.dart';
import 'package:markdown/markdown.dart' as md;
import 'package:material_ui/material_ui.dart';

/// Recognises an equation in a reply: `\(…\)` or `$…$`, drawn within its
/// sentence, and `\[…\]` or `$$…$$`, drawn on a line of its own.
///
/// Replies hold more prices and tickers than equations, so `$…$` counts only
/// with no space just inside the signs, no letter, digit or `$` just outside
/// them, and no amount before a word or bracket at its start: "$5 and $10",
/// "$AAPL/$MSFT" and "$5 (US$)" stay text.
class MathSyntax extends md.InlineSyntax {
  MathSyntax()
    : super(
        r'\\\(([\s\S]+?)\\\)'
        r'|\\\[([\s\S]+?)\\\]'
        r'|\$\$([\s\S]+?)\$\$'
        r'|(?<![\w$])\$(?=\S)(?!\d[\d.,]*[kMB]?\s+[A-Za-z(])'
        r'((?:\\.|[^\\$\n])+)(?<=\S)\$(?![\w$])',
      );

  /// Forms taller than a line of text. The Markdown package gives every line
  /// of a paragraph the same height, so within a sentence they would cover the
  /// lines around them; they get a line of their own instead.
  static final _tall = RegExp(
    r'\\(begin|displaystyle|dfrac|cfrac|dbinom|limits|underbrace|overbrace)\b',
  );

  @override
  bool onMatch(md.InlineParser parser, Match match) {
    final inline = match[1] ?? match[4];
    final display = inline == null || _tall.hasMatch(inline);
    parser.addNode(
      md.Element.empty('math')
        ..attributes['source'] = match[0]!
        ..attributes['tex'] = inline ?? match[2] ?? match[3]!
        ..attributes['style'] = display ? 'display' : 'text',
    );
    return true;
  }
}

/// Keeps the lines of a `\[…\]` or `$$…$$` equation in one paragraph for
/// [MathSyntax], so that a line of it starting with `-` or `=` does not become
/// a list or a heading.
class MathLinesSyntax extends md.BlockSyntax {
  const MathLinesSyntax();

  static final _opening = RegExp(r'^ {0,3}(\\\[|\$\$)');

  @override
  RegExp get pattern => _opening;

  @override
  bool canParse(md.BlockParser parser) => _lineCount(parser) > 0;

  @override
  md.Node parse(md.BlockParser parser) {
    final lines = <String>[];
    for (var left = _lineCount(parser); left > 0; left--) {
      lines.add(parser.current.content);
      parser.advance();
    }
    return md.Element('p', [md.UnparsedContent(lines.join('\n').trim())]);
  }

  /// How many lines the equation starting here takes, or 0 when none starts
  /// or it is not closed before a blank line, as while a reply streams in.
  int _lineCount(md.BlockParser parser) {
    final opening = _opening.firstMatch(parser.current.content);
    if (opening == null) return 0;
    final closing = opening[1] == r'\[' ? r'\]' : r'$$';
    if (parser.current.content.contains(closing, opening.end)) return 1;
    for (var ahead = 1; ; ahead++) {
      final line = parser.peek(ahead)?.content;
      if (line == null || line.trim().isEmpty) return 0;
      if (line.contains(closing)) return ahead + 1;
    }
  }
}

/// Draws the equations [MathSyntax] finds. One too wide for the chat shrinks to
/// fit, so no part of it is hidden. It is selected and copied as its source,
/// and shows its source when it cannot be drawn.
class MathBuilder extends MarkdownElementBuilder {
  @override
  Widget visitElementAfterWithContext(
    BuildContext context,
    md.Element element,
    TextStyle? preferredStyle,
    TextStyle? parentStyle,
  ) {
    final source = element.attributes['source']!;
    final tex = element.attributes['tex']!;
    final display = element.attributes['style'] == 'display';
    final math = Math.tex(
      tex,
      mathStyle: display ? MathStyle.display : MathStyle.text,
      textStyle: TextStyle(
        // The math font's letters are smaller than the system font's.
        fontSize: (parentStyle?.fontSize ?? 14) * 1.1,
        fontWeight: FontWeight.normal,
        color: parentStyle?.color,
      ),
      // Text already scales a widget inside it to the device's text size.
      textScaleFactor: display ? null : 1,
      onErrorFallback: (_) => Text(source),
    );
    if (math.parseError != null || tex.trim().isEmpty) {
      return Text.rich(TextSpan(text: source, style: parentStyle));
    }
    final equation = FittedBox(
      fit: BoxFit.scaleDown,
      child: Stack(
        children: [
          math,
          // Drawn math holds no text to select, so its source lies over it
          // unseen for the chat's selection to highlight and copy.
          Positioned.fill(
            child: IgnoreBaseline(
              child: FittedBox(
                fit: BoxFit.fill,
                child: Text(
                  source,
                  style: const TextStyle(color: Colors.transparent),
                ),
              ),
            ),
          ),
        ],
      ),
    );
    if (display) return Center(heightFactor: 1, child: equation);
    // The Markdown package joins a Text's spans to the sentence around them;
    // any other widget would break the sentence into blocks.
    return Text.rich(
      TextSpan(
        children: [
          WidgetSpan(
            alignment: PlaceholderAlignment.baseline,
            baseline: TextBaseline.alphabetic,
            child: equation,
          ),
        ],
      ),
    );
  }
}
