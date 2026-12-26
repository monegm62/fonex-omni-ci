#!/usr/bin/env perl
# Reads one migration (stdin; the argument is its file name) and prints why the product must stop for it. No output: the
# running version may go on working while it runs. Only the short list below is known; everything else is a reason.
#   - a new table, and everything that belongs to a table made in the same file
#   - a new column that may be empty, or that has a constant as its default
#   - a new index, built concurrently and not unique
use strict;
use warnings;

local $/;
my $file = $ARGV[0] // '';
my $text = <STDIN>;
$text =~ s/\r//g;
my (@strings, %why, %made);

sub stop { my $line = shift; $line =~ s/\@(\d+)\@/'$strings[$1]'/g; $line =~ s/\s+/ /g; $why{substr($line, 0, 90)} = 1; return }
sub keep { push @strings, shift; return '@' . $#strings . '@' }
# Texts become @0@, @1@ ... and comments go, so that what is left is only code.
sub mask {
  my $quoted = shift;
  $text =~ s{($quoted)|\#[^\n]*}{ defined $1 ? keep(substr($1, 0)) : '' }ge;
  s/^[rfRF]?("""|'''|"|')(.*)\1$/$2/s for @strings;
}
sub used { return @strings[$text =~ /\@(\d+)\@/g] } # not those of the way down
# "a, [b, c], d" -> a | [b, c] | d
sub parts {
  my ($depth, @out) = (0, '');
  for my $c (split //, shift) {
    $depth++ if $c =~ /[(\[{]/;
    $depth-- if $c =~ /[)\]}]/;
    if ($c eq ',' && !$depth) { push @out, ''; next }
    $out[-1] .= $c;
  }
  s/^\s+|\s+$//gs for @out;
  return grep { length } @out;
}
sub lines { # one statement a line: a line goes on while a bracket is open or it ends with a comma
  my ($depth, $open, @out) = (0, 0);
  for my $line (split /\n/, $text) {
    if ($open) { $out[-1] .= " $line" } else { push @out, $line }
    $depth += () = $line =~ /[(\[{]/g;
    $depth -= () = $line =~ /[)\]}]/g;
    $open = $depth > 0 || $line =~ /[,\\]\s*$/;
  }
  s/^\s+|\s+$//g for @out;
  return grep { length } @out;
}
sub name { # the table that is meant: 'public.a', :a -> a
  my $word = shift;
  $word = $strings[$1] if $word =~ /^\@(\d+)\@$/;
  $word =~ s/^:|^public\.//g;
  return $word;
}
# The only raw SQL that is known.
sub index_sql { return $strings[shift] =~ /^\s*CREATE\s+INDEX\s+CONCURRENTLY\s+(IF\s+NOT\s+EXISTS\s+)?[\w.]+\s+ON\s+[^;]*;?\s*$/i }

sub ruby {
  $text =~ s/<<[~-](['"]?)(\w+)\1(?:\.squish)?([^\n]*)\n(.*?)\n\h*\2$/keep($4) . $3/gmse;
  # Two helpers that hold no surprise: no time limit for an index, and the leftover of a cancelled run.
  my $helpers = 0;
  for ("def without_time_limit limit = select_value('SHOW statement_timeout') execute('SET statement_timeout = 0') yield ensure "
      . 'execute("SET statement_timeout = #{connection.quote(limit)}") if limit end',
    'def left_invalid?(table, name) index = connection.quote("#{table.split(\'.\').first}.#{name}") '
      . 'select_value("SELECT 1 FROM pg_index WHERE indexrelid = to_regclass(#{index}) AND NOT indisvalid").present? end') {
    my $known = join '\s+', map { quotemeta } split / /;
    $helpers++ if $text =~ s/^\h*$known$//m;
  }
  mask(qr/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/);
  # The way down is not run.
  $text =~ s/^(\h*)def down\n.*?^\1end$//ms or $text =~ s/^\h*def down;\s*end$//m;

  my $string = '\@\d+\@';
  my $value = qr/(?:$string|:\w+|-?\d+(?:\.\d+)?|true|false|nil|\[\s*\]|\{\s*\})/;
  my $list = qr/(?:%[iw]\[[^\]]*\]|\[[\s\w:,\@]*\])/;
  my $plain = qr/(?:$value|$list|[A-Z][A-Z_]*|[a-z_]\w*)/; # the last two: a constant or a variable of this file
  my $options = qr/(?:,\s*\w+:\s*(?:$plain|\{[\s\w:,\@]*\}|->\s*\{\s*$string\s*\}))*/;
  my (%methods, %variables);
  $methods{$1} = 1 while $text =~ /^\h*def (\w+)/mg;
  while ($text =~ /\|([\w\s,()]*)\||^\h*def \w+\(([\w\s,]*)\)/mg) { $variables{$_} = 1 for ($1 // $2) =~ /\w+/g }
  for (used()) { while (/#\{(.*?)\}/g) { return stop("code inside a text: $_") unless $variables{$1} || $1 =~ /^[A-Z_]+$/ } }
  # A lone word that is no variable would be a call.
  my $calls = sub {
    my $code = shift;
    $code =~ s/%[iw]\[[^\]]*\]|:\w+|\b\w+:|->//g;
    return grep { !$variables{$_} && !/^(?:true|false|nil)$/ } $code =~ /(?<![\w\@])([a-z_]\w*)/g;
  };
  my $transaction = $text !~ /^\h*disable_ddl_transaction!$/m;

  my @lines = lines();
  /^create_table[ (]\s*($string|:\w+)/ and $made{name($1)} = 1 for @lines;
  my $check;
  $check = sub {
    my $line = shift;
    return if $line =~ /^(?:end|private|disable_ddl_transaction!|class \w+ < ActiveRecord::Migration\[[\d.]+\])$/;
    if ($line =~ /^def (\w+)(?:\([\w\s,]*\))?$/) {
      return $1 =~ /^(?:create_table|add_\w+|execute)$/ ? stop($line) : undef;
    }
    return if $line =~ /^[A-Z][A-Z_]* = [\s\w:,=>\@\[\]{}%|+()]*(?:\.freeze)?$/ && $line !~ /\w\s*\(|\w\s+[\@:]|=\s*[a-z]/;
    return if $line =~ /^(\w+)((?:[ (]\s*$plain(?:,\s*$plain)*\s*\)?)?)$/ && $methods{$1} && !$calls->($2);
    return if $line eq 'without_time_limit do' && $helpers;
    return if $line =~ /^(?:$list|[A-Z][A-Z_]*)\.each do \|[\w\s,()]*\|$/;
    return $check->($1) if $line =~ /^(?:$list|[A-Z][A-Z_]*)\.each \{ \|[\w\s,()]*\| (.*) \}$/;
    return if $helpers == 2 && $line =~ /^remove_index table, name: name, algorithm: :concurrently if left_invalid\?\(table, name\)$/;
    return if $line =~ /^execute[ (]\s*\@(\d+)\@\s*\)?$/ && !$transaction && index_sql($1);

    return stop($line) unless $line =~ /^(add_\w+)(?:\s+|\(\s*)($plain,.*?)\s*\)?$/ && $line !~ /\b(?:if|unless|while|until|and|or|rescue|do)\b/;
    my ($call, @args) = ($1, parts($2));
    my $new = $args[0] =~ /^(?:$string|:\w+)$/ && $made{name($args[0])};
    return stop($line) if @args < 2 || $args[1] !~ /^$plain$/ || $calls->(join ', ', @args);
    my @rest = @args[2 .. $#args];
    my $type = $call eq 'add_column' ? shift @rest // '' : '';
    my $rest = join '', map { ", $_" } @rest;
    return stop($line) unless $rest =~ /^$options$/;
    return if $new && $call =~ /^add_(?:column|index|foreign_key|check_constraint|reference|timestamps)$/;
    if ($call eq 'add_column') {
      return stop($line) if $type !~ /^:(?!primary_key|serial|bigserial|virtual)\w+$/;
      my %is = map { /^(\w+):\s*(.*)$/s } @rest;
      for (keys %is) { return stop($line) unless /^(?:null|default|limit|array|precision|scale|comment|if_not_exists)$/ && $is{$_} =~ /^$value$/ }
      return stop("a new column that must be filled: $line") if ($is{null} // 'true') ne 'true' && ($is{default} // 'nil') eq 'nil';
      return;
    }
    return if $call eq 'add_index' && !$transaction && $rest =~ /, algorithm: :concurrently(?:,|$)/ && $rest !~ /unique/;
    return stop($line);
  };

  my $table; # the variable of the create_table block we are in
  for my $line (@lines) {
    if ($table) {
      if ($line eq 'end') { $table = undef }
      elsif ($line !~ /^\Q$table\E\.(?!remove|rename|change)\w+(?:\s+$plain(?:,\s*$plain)*$options)?$/ || $calls->($line =~ s/^\w+\.\w+//r)) { stop($line) }
    } elsif ($line =~ /^create_table[ (]\s*(?:$string|:\w+)($options)\s*\)? do \|(\w+)\|$/) {
      $table = $2;
      stop($line) if $1 =~ /\b(?:force|if_not_exists|as|options|temporary)\b/;
    } else { $check->($line) }
  }
}

sub python {
  mask(qr/[rfRF]?(?:"""(?:[^\\]|\\.)*?"""|'''(?:[^\\]|\\.)*?'''|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')/s);
  $text =~ s/^def downgrade\(.*?(?=^\S|\z)//ms;
  for (used()) { return stop("code inside a text: $_") if /\{\w+[.(]/ }
  my %helpers = map { $_ => 1 } $text =~ /^def (\w+)\(/mg;
  # Only descriptions of columns and constraints; nothing that does something.
  my $harmless = sub {
    my $code = shift;
    return 0 if $code !~ /^[\w\s.,:=()\[\]{}*\@-]*$/ || $code =~ /\b(?:if|for|lambda|await|yield|import)\b/;
    while ($code =~ /([\w.]+)\s*\(/g) {
      return 0 unless $helpers{$1} || $1 =~ /^(?:sa|postgresql)\.(?:[A-Z]\w*|text|false|true|null|func\.now|func\.gen_random_uuid)$/;
    }
    return 1;
  };
  my $table = sub { # its name and its schema, as they are written
    my ($name, @rest) = @_;
    my ($schema) = map { /^schema\s*=\s*(\S+)$/ ? $1 : () } @rest;
    return join '|', map { defined $_ ? name($_) : '' } $name, $schema;
  };
  my $constant = sub {
    my $code = shift;
    return 1 if $code =~ /^(?:\@\d+\@|sa\.(?:false|true)\(\))$/;
    return $code =~ /^sa\.text\(\@(\d+)\@\)$/ && $strings[$1] =~ /^(?:'[^']*'(?:::\w+(?:\[\])?)?|-?\d+(?:\.\d+)?|true|false)$/i;
  };

  my @lines = lines();
  for (@lines) { $made{$table->(parts($1))} = 1 if /^op\.create_table\((.*)\)$/s }
  for my $line (@lines) {
    next if $line =~ /^(?:\@\d+\@|pass|import sqlalchemy as sa|from (?:sqlalchemy\.dialects|alembic|__future__|typing|collections\.abc) import [\w\s,]+)$/;
    next if $line =~ /^def \w+\(.*\)(?:\s*->\s*[\w.\[\], |]+)?:$/;
    next if $line =~ /^(?:return |\w+(?:\s*:\s*[\w\[\], |]+)?\s*=\s*)(.*)$/s && $harmless->($1);
    next if $line =~ /^for [\w\s,()]+ in (.*):$/s && $harmless->($1);
    next if $line eq 'with op.get_context().autocommit_block():';
    if ($line =~ /^op\.execute\(\@(\d+)\@\)$/) { index_sql($1) ? next : (stop($line), next) }
    unless ($line =~ /^op\.(\w+)\((.*)\)$/s) { stop($line); next }
    my ($call, @args) = ($1, parts($2 =~ s/\bop\.f\((\@\d+\@)\)/$1/gr));
    unless ($harmless->(join ', ', @args)) { stop($line); next }
    if ($call eq 'create_table') { stop($line) if grep { /^(?:if_not_exists|prefixes)/ } @args; next }
    # The table is the first word of add_column, the second of an index or a constraint.
    my $of = $call eq 'add_column' ? 0 : 1;
    my @options = @args[$of + 1 .. $#args];
    next if $made{$table->($args[$of] // '', @options)} && $call =~ /^(?:add_column|create_(?:index|foreign_key|check_constraint|unique_constraint))$/;
    if ($call eq 'create_index') {
      stop($line) if !grep({ /^postgresql_concurrently\s*=\s*True$/ } @options) || grep { /^unique/ } @options;
    } elsif ($call eq 'add_column' && @options && $options[0] =~ /^sa\.Column\((.*)\)$/s) {
      my ($column, $type, @rest) = parts($1);
      my %is = map { /^(\w+)\s*=\s*(.*)$/s ? ($1 => $2) : ($_ => '') } @rest;
      my $known = ($type // '') =~ /^(?:(?:sa|postgresql)\.[A-Z]\w*(?:\(.*\))?|[A-Z][A-Z_]*)$/s && $type !~ /ForeignKey|Computed|Identity/;
      for (keys %is) {
        $known = 0 unless ($_ eq 'nullable' && $is{$_} =~ /^(?:True|False)$/) || ($_ eq 'server_default' && $constant->($is{$_})) || $_ eq 'comment';
      }
      if (!$known) { stop($line) }
      elsif (($is{nullable} // '') eq 'False' && !$is{server_default}) { stop("a new column that must be filled: $line") }
      stop($line) if grep { !/^schema\s*=/ } @options[1 .. $#options];
    } else { stop($line) }
  }
}

if ($file =~ /\.rb$/) { ruby() }
elsif ($file =~ /\.py$/) { python() }
else { stop('only Ruby and Python migrations are read') }
print join('; ', sort keys %why);
