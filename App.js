import React, { useState, useEffect, useRef } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  Alert,
  TextInput,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import * as Speech from 'expo-speech';
import * as DocumentPicker from 'expo-document-picker';

import { extractTextFromPdf } from './utils/pdfExtractor';

export default function App() {
  const [bookTitle, setBookTitle] = useState('');
  const [pages, setPages] = useState([]);
  const [headings, setHeadings] = useState([]);
  const [currentPage, setCurrentPage] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [speed, setSpeed] = useState(1.0);
  const [voices, setVoices] = useState([]);
  const [selectedVoice, setSelectedVoice] = useState(null);
  const [showVoices, setShowVoices] = useState(false);
  const [showToc, setShowToc] = useState(false);
  const [jumpToPage, setJumpToPage] = useState('');
  const playingRef = useRef(false);
  const currentPageRef = useRef(0);
  const scrollRef = useRef(null);

  useEffect(() => {
    Speech.getAvailableVoicesAsync().then((v) => {
      const englishVoices = v.filter(
        (voice) => voice.language && voice.language.startsWith('en')
      );
      setVoices(englishVoices);
      const preferred = englishVoices.find(
        (voice) =>
          voice.quality === 'Enhanced' ||
          voice.name?.toLowerCase().includes('samantha') ||
          voice.name?.toLowerCase().includes('google')
      );
      if (preferred) setSelectedVoice(preferred.identifier);
    });
  }, []);

  useEffect(() => {
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [currentPage]);

  const pickPdf = async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: 'application/pdf',
        copyToCacheDirectory: true,
      });

      if (result.canceled) return;

      const file = result.assets[0];
      setIsLoading(true);
      setBookTitle(file.name.replace('.pdf', ''));

      try {
        const extracted = await extractTextFromPdf(file.uri);

        // Filter out blank pages
        const nonEmptyPages = extracted.pages.filter(
          (p) => p.text.trim().length > 0
        );

        if (nonEmptyPages.length === 0) {
          Alert.alert(
            'Extraction Issue',
            'Could not extract text from this PDF. It may be scanned/image-based.'
          );
          setIsLoading(false);
          return;
        }

        // Update heading pageIndex to match filtered array
        const pageNumToIndex = {};
        nonEmptyPages.forEach((p, idx) => {
          pageNumToIndex[p.page] = idx;
        });
        const mappedHeadings = extracted.headings
          .filter((h) => pageNumToIndex[h.page] !== undefined)
          .map((h) => ({ ...h, pageIndex: pageNumToIndex[h.page] }));

        console.log(
          `Extracted ${nonEmptyPages.length} pages, ${mappedHeadings.length} headings detected`
        );
        console.log(
          `Body font: ${extracted.bodyFontSize}, Body gap: ${extracted.bodyLineGap}`
        );

        setPages(nonEmptyPages);
        setHeadings(mappedHeadings);
        setCurrentPage(0);
        currentPageRef.current = 0;
      } catch (err) {
        Alert.alert('Error', 'Failed to extract text: ' + err.message);
      }

      setIsLoading(false);
    } catch (err) {
      Alert.alert('Error', 'Failed to pick document: ' + err.message);
      setIsLoading(false);
    }
  };

  const speakPage = (index) => {
    if (index >= pages.length) {
      setIsPlaying(false);
      playingRef.current = false;
      Alert.alert('Done', 'Finished reading the book!');
      return;
    }

    const options = {
      rate: speed,
      onDone: () => {
        if (playingRef.current) {
          const next = currentPageRef.current + 1;
          setCurrentPage(next);
          currentPageRef.current = next;
          speakPage(next);
        }
      },
      onError: (error) => {
        console.error('Speech error:', error);
        setIsPlaying(false);
        playingRef.current = false;
      },
    };

    if (selectedVoice) {
      options.voice = selectedVoice;
    }

    Speech.speak(pages[index].text, options);
  };

  const play = () => {
    if (pages.length === 0) return;
    setIsPlaying(true);
    playingRef.current = true;
    speakPage(currentPageRef.current);
  };

  const pause = () => {
    Speech.stop();
    setIsPlaying(false);
    playingRef.current = false;
  };

  const goToPage = (index) => {
    Speech.stop();
    playingRef.current = false;
    const clamped = Math.max(0, Math.min(index, pages.length - 1));
    setCurrentPage(clamped);
    currentPageRef.current = clamped;
    if (isPlaying) {
      playingRef.current = true;
      speakPage(clamped);
    }
  };

  const skipForward = () => goToPage(currentPageRef.current + 1);
  const skipBack = () => goToPage(currentPageRef.current - 1);

  const handleJumpToPage = () => {
    const targetPdfPage = parseInt(jumpToPage, 10);
    if (isNaN(targetPdfPage)) return;
    const index = pages.findIndex((p) => p.page === targetPdfPage);
    if (index >= 0) {
      goToPage(index);
    } else {
      const closest = pages.reduce((prev, curr) =>
        Math.abs(curr.page - targetPdfPage) < Math.abs(prev.page - targetPdfPage)
          ? curr
          : prev
      );
      goToPage(pages.indexOf(closest));
    }
    setJumpToPage('');
  };

  const changeSpeed = () => {
    const speeds = [0.75, 1.0, 1.25, 1.5, 1.75, 2.0];
    const currentIndex = speeds.indexOf(speed);
    const nextSpeed = speeds[(currentIndex + 1) % speeds.length];
    setSpeed(nextSpeed);
    if (isPlaying) {
      Speech.stop();
      playingRef.current = true;
      setTimeout(() => speakPage(currentPageRef.current), 100);
    }
  };

  // Find the current section heading
  const currentSection = headings
    .filter((h) => h.pageIndex <= currentPage)
    .pop();

  const progress =
    pages.length > 0 ? ((currentPage + 1) / pages.length) * 100 : 0;
  const currentPageData = pages[currentPage];
  const totalChars = pages.reduce((sum, p) => sum + p.text.length, 0);

  // Render page lines with type-specific styling
  const renderPageLines = () => {
    if (!currentPageData?.lines) return null;

    // Group consecutive footnotes together
    const elements = [];
    let inFootnotes = false;

    currentPageData.lines.forEach((line, idx) => {
      switch (line.type) {
        case 'header':
          elements.push(
            <View key={idx} style={styles.headerLine}>
              <Text style={styles.headerLineText}>{line.text}</Text>
              <Text style={styles.lineTypeTag}>HEADER</Text>
            </View>
          );
          break;
        case 'footer':
          elements.push(
            <View key={idx} style={styles.footerLine}>
              <Text style={styles.footerLineText}>{line.text}</Text>
              <Text style={styles.lineTypeTag}>FOOTER</Text>
            </View>
          );
          break;
        case 'heading':
          elements.push(
            <Text key={idx} style={styles.headingText}>
              {line.text}
            </Text>
          );
          break;
        case 'footnote':
          if (!inFootnotes) {
            inFootnotes = true;
            elements.push(
              <View key={`fn-divider-${idx}`} style={styles.footnoteDivider} />
            );
          }
          elements.push(
            <Text key={idx} style={styles.footnoteText}>
              {line.text}
            </Text>
          );
          break;
        default:
          inFootnotes = false;
          elements.push(
            <Text key={idx} style={styles.bodyText}>
              {line.text}
            </Text>
          );
      }
    });

    return elements;
  };

  return (
    <View style={styles.container}>
      <StatusBar style="light" />
      <Text style={styles.header}>AudioBook Reader</Text>

      <TouchableOpacity style={styles.pickButton} onPress={pickPdf}>
        <Text style={styles.pickButtonText}>
          {bookTitle ? `Loaded: ${bookTitle}` : 'Pick a PDF'}
        </Text>
      </TouchableOpacity>

      {isLoading && (
        <View style={styles.loadingContainer}>
          <ActivityIndicator size="large" color="#e94560" />
          <Text style={styles.loadingText}>Extracting text...</Text>
        </View>
      )}

      {pages.length > 0 && (
        <>
          {/* Current section */}
          {currentSection && (
            <Text style={styles.sectionLabel} numberOfLines={1}>
              {currentSection.text}
            </Text>
          )}

          {/* Progress */}
          <View style={styles.progressContainer}>
            <View style={styles.progressBar}>
              <View style={[styles.progressFill, { width: `${progress}%` }]} />
            </View>
            <Text style={styles.progressText}>
              PDF Page {currentPageData?.page} | Page {currentPage + 1} of{' '}
              {pages.length} ({Math.round(progress)}%)
            </Text>
          </View>

          {/* Jump to page + TOC button */}
          <View style={styles.jumpRow}>
            <TextInput
              style={styles.jumpInput}
              placeholder="Go to PDF page..."
              placeholderTextColor="#666"
              keyboardType="number-pad"
              value={jumpToPage}
              onChangeText={setJumpToPage}
              onSubmitEditing={handleJumpToPage}
            />
            <TouchableOpacity style={styles.jumpButton} onPress={handleJumpToPage}>
              <Text style={styles.jumpButtonText}>Go</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.jumpButton, styles.tocButton]}
              onPress={() => setShowToc(!showToc)}
            >
              <Text style={styles.jumpButtonText}>
                TOC ({headings.length})
              </Text>
            </TouchableOpacity>
          </View>

          {/* Table of Contents */}
          {showToc && (
            <ScrollView style={styles.tocList}>
              {headings.length === 0 ? (
                <Text style={styles.tocEmpty}>
                  No section headings detected in this PDF.
                </Text>
              ) : (
                headings.map((h, idx) => (
                  <TouchableOpacity
                    key={idx}
                    style={[
                      styles.tocItem,
                      h.pageIndex === currentPage && styles.tocItemActive,
                    ]}
                    onPress={() => {
                      goToPage(h.pageIndex);
                      setShowToc(false);
                    }}
                  >
                    <Text
                      style={[
                        styles.tocItemText,
                        h.pageIndex === currentPage && styles.tocItemTextActive,
                      ]}
                      numberOfLines={1}
                    >
                      {h.text}
                    </Text>
                    <Text style={styles.tocPageNum}>p.{h.page}</Text>
                  </TouchableOpacity>
                ))
              )}
            </ScrollView>
          )}

          {/* Full text of current page with heading styling */}
          <ScrollView ref={scrollRef} style={styles.textView}>
            <Text style={styles.pageLabel}>
              --- PDF Page {currentPageData?.page} ---
            </Text>
            <View>{renderPageLines()}</View>
            <Text style={styles.charCount}>
              {currentPageData?.text.length} chars |{' '}
              {currentPageData?.lines?.filter((l) => l.type === 'heading').length || 0} heading |{' '}
              {currentPageData?.lines?.filter((l) => l.type === 'footnote').length || 0} footnote |{' '}
              {currentPageData?.lines?.filter((l) => l.type === 'header' || l.type === 'footer').length || 0} hdr/ftr
            </Text>
          </ScrollView>

          {/* Playback Controls */}
          <View style={styles.controls}>
            <TouchableOpacity style={styles.controlButton} onPress={skipBack}>
              <Text style={styles.controlIcon}>{'<<'}</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.controlButton, styles.playButton]}
              onPress={isPlaying ? pause : play}
            >
              <Text style={styles.playIcon}>{isPlaying ? '||' : '>'}</Text>
            </TouchableOpacity>

            <TouchableOpacity style={styles.controlButton} onPress={skipForward}>
              <Text style={styles.controlIcon}>{'>>'}</Text>
            </TouchableOpacity>
          </View>

          {/* Speed & Voice */}
          <View style={styles.optionsRow}>
            <TouchableOpacity style={styles.optionButton} onPress={changeSpeed}>
              <Text style={styles.optionText}>{speed}x Speed</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.optionButton}
              onPress={() => setShowVoices(!showVoices)}
            >
              <Text style={styles.optionText}>Voice</Text>
            </TouchableOpacity>
          </View>

          {showVoices && (
            <ScrollView style={styles.voiceList}>
              {voices.slice(0, 15).map((voice) => (
                <TouchableOpacity
                  key={voice.identifier}
                  style={[
                    styles.voiceItem,
                    selectedVoice === voice.identifier && styles.voiceItemSelected,
                  ]}
                  onPress={() => {
                    setSelectedVoice(voice.identifier);
                    setShowVoices(false);
                  }}
                >
                  <Text style={styles.voiceItemText}>
                    {voice.name} ({voice.language})
                    {voice.quality === 'Enhanced' ? ' *' : ''}
                  </Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          )}

          <Text style={styles.stats}>
            {totalChars.toLocaleString()} total chars |{' '}
            {pages.length} pages | {headings.length} sections
          </Text>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#1a1a2e',
    paddingTop: 60,
    paddingHorizontal: 20,
  },
  header: {
    fontSize: 28,
    fontWeight: 'bold',
    color: '#eee',
    textAlign: 'center',
    marginBottom: 20,
  },
  pickButton: {
    backgroundColor: '#16213e',
    borderRadius: 12,
    padding: 18,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#e94560',
    borderStyle: 'dashed',
  },
  pickButtonText: {
    color: '#e94560',
    fontSize: 16,
    fontWeight: '600',
  },
  loadingContainer: {
    alignItems: 'center',
    marginTop: 30,
  },
  loadingText: {
    color: '#888',
    marginTop: 10,
  },
  sectionLabel: {
    color: '#e94560',
    fontSize: 14,
    fontWeight: '600',
    textAlign: 'center',
    marginTop: 12,
    paddingHorizontal: 10,
  },
  progressContainer: {
    marginTop: 8,
  },
  progressBar: {
    height: 6,
    backgroundColor: '#16213e',
    borderRadius: 3,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    backgroundColor: '#e94560',
    borderRadius: 3,
  },
  progressText: {
    color: '#888',
    fontSize: 12,
    textAlign: 'center',
    marginTop: 6,
  },
  jumpRow: {
    flexDirection: 'row',
    marginTop: 10,
    gap: 8,
  },
  jumpInput: {
    flex: 1,
    backgroundColor: '#16213e',
    borderRadius: 8,
    padding: 10,
    color: '#eee',
    fontSize: 14,
  },
  jumpButton: {
    backgroundColor: '#e94560',
    borderRadius: 8,
    paddingHorizontal: 16,
    justifyContent: 'center',
  },
  tocButton: {
    backgroundColor: '#0f3460',
  },
  jumpButtonText: {
    color: '#fff',
    fontWeight: '600',
    fontSize: 13,
  },
  tocList: {
    maxHeight: 250,
    backgroundColor: '#16213e',
    borderRadius: 12,
    marginTop: 8,
    padding: 8,
  },
  tocEmpty: {
    color: '#666',
    fontSize: 13,
    textAlign: 'center',
    padding: 16,
  },
  tocItem: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 8,
  },
  tocItemActive: {
    backgroundColor: '#e94560',
  },
  tocItemText: {
    color: '#ccc',
    fontSize: 13,
    flex: 1,
    marginRight: 8,
  },
  tocItemTextActive: {
    color: '#fff',
    fontWeight: '600',
  },
  tocPageNum: {
    color: '#888',
    fontSize: 12,
  },
  textView: {
    flex: 1,
    backgroundColor: '#16213e',
    borderRadius: 12,
    padding: 14,
    marginTop: 8,
  },
  pageLabel: {
    color: '#e94560',
    fontSize: 13,
    fontWeight: '600',
    textAlign: 'center',
    marginBottom: 10,
  },
  headerLine: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#1a1a2e',
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
    marginBottom: 8,
  },
  headerLineText: {
    color: '#888',
    fontSize: 12,
    fontStyle: 'italic',
  },
  footerLine: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#1a1a2e',
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
    marginTop: 8,
  },
  footerLineText: {
    color: '#888',
    fontSize: 12,
    fontStyle: 'italic',
  },
  lineTypeTag: {
    color: '#555',
    fontSize: 9,
    fontWeight: '700',
    letterSpacing: 1,
    textTransform: 'uppercase',
  },
  headingText: {
    color: '#e94560',
    fontSize: 18,
    fontWeight: 'bold',
    marginTop: 16,
    marginBottom: 8,
  },
  bodyText: {
    color: '#ddd',
    fontSize: 14,
    lineHeight: 22,
  },
  footnoteDivider: {
    height: 1,
    backgroundColor: '#444',
    marginTop: 16,
    marginBottom: 8,
    width: '40%',
  },
  footnoteText: {
    color: '#aaa',
    fontSize: 12,
    lineHeight: 18,
    fontStyle: 'italic',
    paddingLeft: 8,
  },
  charCount: {
    color: '#555',
    fontSize: 11,
    textAlign: 'right',
    marginTop: 10,
    paddingBottom: 10,
  },
  controls: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 10,
    gap: 20,
  },
  controlButton: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: '#16213e',
    justifyContent: 'center',
    alignItems: 'center',
  },
  playButton: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: '#e94560',
  },
  controlIcon: {
    color: '#e94560',
    fontSize: 20,
    fontWeight: 'bold',
  },
  playIcon: {
    color: '#fff',
    fontSize: 24,
    fontWeight: 'bold',
  },
  optionsRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 16,
    marginTop: 10,
  },
  optionButton: {
    backgroundColor: '#16213e',
    borderRadius: 20,
    paddingHorizontal: 20,
    paddingVertical: 10,
  },
  optionText: {
    color: '#e94560',
    fontSize: 14,
    fontWeight: '600',
  },
  voiceList: {
    maxHeight: 200,
    backgroundColor: '#16213e',
    borderRadius: 12,
    marginTop: 10,
    padding: 8,
  },
  voiceItem: {
    padding: 10,
    borderRadius: 8,
  },
  voiceItemSelected: {
    backgroundColor: '#e94560',
  },
  voiceItemText: {
    color: '#ccc',
    fontSize: 13,
  },
  stats: {
    color: '#555',
    fontSize: 12,
    textAlign: 'center',
    marginTop: 8,
    marginBottom: 20,
  },
});
