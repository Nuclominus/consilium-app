// SPDX-License-Identifier: GPL-3.0-or-later
//! Speech to text for Consilium: the protocol is described in src/voice/engine.ts.

use std::io::{self, BufRead, Read, Write};
use std::path::Path;
use std::process::ExitCode;
use tinyasr::{DEFAULT_BEAM, Models, SAMPLE_RATE, Transcription, Vad, VadState, Word};

const LANGUAGE: &str = "uk";
/// Under the Ukrainian code the model also writes English, but sometimes loses a whole English sentence.
const SECOND_LANGUAGE: &str = "en";
const MAX_THREADS: usize = 4;

struct Phrase {
    id: u64,
    samples: usize,
    terms: usize,
}

fn quoted(text: &str) -> String {
    let mut out = String::from("\"");
    for c in text.chars() {
        match c {
            '"' | '\\' => out.extend(['\\', c]),
            c if c < ' ' => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn reply(line: &str) -> io::Result<()> {
    let mut out = io::stdout().lock();
    writeln!(out, "{line}")?;
    out.flush()
}

fn header(line: &str) -> Option<Phrase> {
    let mut phrase = Phrase { id: 0, samples: 0, terms: 0 };
    let mut seen = 0;
    for pair in line.trim().strip_prefix('{')?.strip_suffix('}')?.split(',') {
        let (key, value) = pair.split_once(':')?;
        let value: u64 = value.trim().parse().ok()?;
        match key.trim() {
            "\"id\"" => phrase.id = value,
            "\"samples\"" => phrase.samples = value.try_into().ok()?,
            "\"terms\"" => phrase.terms = value.try_into().ok()?,
            _ => continue,
        }
        seen += 1;
    }
    (seen == 3).then_some(phrase)
}

struct Recognizer {
    models: Models,
    vad: Vad,
}

impl Recognizer {
    fn load(dir: &Path) -> Result<Recognizer, String> {
        let vad = dir.join("silero_vad.onnx");
        let mut models = Models::load_file(dir.join("en-ru-uk.tzf"), &vad)?;
        models.set_threads(std::thread::available_parallelism().map_or(1, |n| n.get()).min(MAX_THREADS));
        let vad = Vad::from_onnx(&std::fs::read(vad).map_err(|e| e.to_string())?)?;
        Ok(Recognizer { models, vad })
    }

    fn words(&self, samples: &[f32], language: &str, from: f32) -> Result<Vec<Word>, String> {
        let mut speech = Transcription::new(&self.models, language, DEFAULT_BEAM)?;
        speech.push(samples);
        speech.finish();
        Ok(speech.flatten().map(|w| Word { start: w.start + from, end: w.end + from, ..w }).collect())
    }

    /// Stretches of speech in seconds, split at pauses.
    fn speech(&self, samples: &[f32]) -> Vec<(f32, f32)> {
        const CHUNK: usize = 512;
        const PAUSE: f32 = 0.5;
        let mut state = VadState::new();
        let mut on = false;
        let mut found: Vec<(f32, f32)> = Vec::new();
        for (i, chunk) in samples.chunks_exact(CHUNK).enumerate() {
            let p = self.vad.chunk(&mut state, chunk);
            on = p > 0.5 || (on && p > 0.35);
            if !on {
                continue;
            }
            let (start, end) = (seconds(i * CHUNK), seconds((i + 1) * CHUNK));
            match found.last_mut() {
                Some(last) if start - last.1 < PAUSE => last.1 = end,
                _ => found.push((start, end)),
            }
        }
        found
    }

    fn recognize(&self, samples: &[f32]) -> Result<String, String> {
        const SHORTEST: f32 = 0.4;
        const MARGIN: f32 = 0.3;
        let mut words = self.words(samples, LANGUAGE, 0.0)?;
        for (start, end) in self.speech(samples) {
            let written = words.iter().any(|w| w.end > start && w.start < end);
            if written || end - start < SHORTEST {
                continue;
            }
            let from = (start - MARGIN).max(0.0);
            let part = &samples[index(from)..index(end + MARGIN).min(samples.len())];
            let missed = self.words(part, SECOND_LANGUAGE, from)?;
            let at = words.partition_point(|w| w.start < start);
            words.splice(at..at, missed);
        }
        let mut text = String::new();
        for word in words {
            if !word.join && !text.is_empty() {
                text.push(' ');
            }
            text.push_str(&word.text);
        }
        Ok(text)
    }
}

fn seconds(samples: usize) -> f32 {
    samples as f32 / SAMPLE_RATE as f32
}

fn index(seconds: f32) -> usize {
    (seconds * SAMPLE_RATE as f32) as usize
}

fn run(recognizer: &Recognizer) -> io::Result<ExitCode> {
    let mut input = io::stdin().lock();
    let mut line = String::new();
    loop {
        line.clear();
        if input.read_line(&mut line)? == 0 {
            return Ok(ExitCode::SUCCESS);
        }
        let Some(phrase) = header(&line) else { return Ok(ExitCode::from(3)) };
        let mut bytes = vec![0; phrase.terms + phrase.samples * 4];
        input.read_exact(&mut bytes)?;
        let samples: Vec<f32> = bytes[phrase.terms..].chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
        drop(bytes);
        reply(&match recognizer.recognize(&samples) {
            Ok(text) => format!("{{\"id\":{},\"text\":{}}}", phrase.id, quoted(&text)),
            Err(e) => format!("{{\"id\":{},\"error\":{}}}", phrase.id, quoted(&e)),
        })?;
    }
}

fn main() -> io::Result<ExitCode> {
    let args: Vec<String> = std::env::args().collect();
    let [_, dir] = args.as_slice() else {
        reply("{\"error\":\"usage: consilium-tinyasr <model folder>\"}")?;
        return Ok(ExitCode::from(2));
    };
    let recognizer = match Recognizer::load(Path::new(dir)) {
        Ok(recognizer) => recognizer,
        Err(e) => {
            reply(&format!("{{\"error\":{}}}", quoted(&format!("the model could not be loaded: {e}"))))?;
            return Ok(ExitCode::from(1));
        }
    };
    reply("{\"ready\":true}")?;
    match run(&recognizer) {
        Err(e) if matches!(e.kind(), io::ErrorKind::UnexpectedEof | io::ErrorKind::BrokenPipe) => Ok(ExitCode::SUCCESS),
        other => other,
    }
}
