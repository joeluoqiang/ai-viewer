import React, { useState, useRef, useEffect } from 'react';
import { Camera, ArrowLeft, Image as ImageIcon, X } from 'lucide-react';
import { GoogleGenAI, Modality } from '@google/genai';

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

class TTSPlayer {
  private audioCtx: AudioContext | null = null;
  private textQueue: string[] = [];
  private audioQueue: AudioBuffer[] = [];
  private isGenerating = false;
  private isPlaying = false;
  private currentSource: AudioBufferSourceNode | null = null;
  public generationId: string | null = null;

  init() {
    if (!this.audioCtx) {
      this.audioCtx = new AudioContext({ sampleRate: 24000 });
    }
    if (this.audioCtx.state === 'suspended') {
      this.audioCtx.resume();
    }
  }

  stop() {
    this.textQueue = [];
    this.audioQueue = [];
    this.isGenerating = false;
    this.isPlaying = false;
    this.generationId = null;
    if (this.currentSource) {
      try {
        this.currentSource.stop();
      } catch (e) {}
      this.currentSource.disconnect();
      this.currentSource = null;
    }
  }

  addText(text: string, id: string) {
    if (this.generationId !== id) return;
    this.textQueue.push(text);
    this.processTextQueue(id);
  }

  private async processTextQueue(id: string) {
    if (this.isGenerating || this.textQueue.length === 0 || this.generationId !== id) return;
    
    this.isGenerating = true;
    const text = this.textQueue.shift()!;
    
    try {
      const response = await ai.models.generateContent({
        model: "gemini-2.5-flash-preview-tts",
        contents: [{ parts: [{ text }] }],
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: 'Kore' },
            },
          },
        },
      });

      const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
      if (base64Audio && this.generationId === id && this.audioCtx) {
        const binaryString = atob(base64Audio);
        const bytes = new Uint8Array(binaryString.length);
        for (let i = 0; i < binaryString.length; i++) {
          bytes[i] = binaryString.charCodeAt(i);
        }
        const pcmData = new Int16Array(bytes.buffer);
        const audioBuffer = this.audioCtx.createBuffer(1, pcmData.length, 24000);
        const channelData = audioBuffer.getChannelData(0);
        for (let i = 0; i < pcmData.length; i++) {
          channelData[i] = pcmData[i] / 32768;
        }
        
        this.audioQueue.push(audioBuffer);
        this.processAudioQueue(id);
      }
    } catch (e) {
      console.error("TTS Error", e);
    } finally {
      this.isGenerating = false;
      this.processTextQueue(id);
    }
  }

  private processAudioQueue(id: string) {
    if (this.isPlaying || this.audioQueue.length === 0 || this.generationId !== id || !this.audioCtx) return;
    
    this.isPlaying = true;
    const audioBuffer = this.audioQueue.shift()!;
    
    const source = this.audioCtx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(this.audioCtx.destination);
    this.currentSource = source;
    
    source.onended = () => {
      this.currentSource = null;
      this.isPlaying = false;
      this.processAudioQueue(id);
    };
    
    source.start();
  }
}

const ttsPlayer = new TTSPlayer();

type HistoryItem = {
  id: string;
  image: string;
  text: string;
  isGenerating: boolean;
};

const saveGuideAsImage = async (item: HistoryItem) => {
  try {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const img = new Image();
    img.crossOrigin = 'anonymous';
    
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = reject;
      img.src = item.image;
    });

    const canvasWidth = 800;
    const imgHeight = (img.height / img.width) * canvasWidth;
    
    ctx.font = '24px serif';
    const lineHeight = 36;
    const padding = 40;
    const textWidth = canvasWidth - padding * 2;
    
    const paragraphs = item.text.split('\n');
    const lines: string[] = [];
    
    for (const paragraph of paragraphs) {
      if (!paragraph.trim()) {
        lines.push('');
        continue;
      }
      const chars = paragraph.split('');
      let line = '';
      for (let n = 0; n < chars.length; n++) {
        const testLine = line + chars[n];
        const metrics = ctx.measureText(testLine);
        if (metrics.width > textWidth && n > 0) {
          lines.push(line);
          line = chars[n];
        } else {
          line = testLine;
        }
      }
      lines.push(line);
    }
    
    const textHeight = lines.length * lineHeight;
    const canvasHeight = imgHeight + textHeight + padding * 3;
    
    canvas.width = canvasWidth;
    canvas.height = canvasHeight;
    
    // Draw background
    ctx.fillStyle = '#f5f5f0';
    ctx.fillRect(0, 0, canvasWidth, canvasHeight);
    
    // Draw image
    ctx.drawImage(img, 0, 0, canvasWidth, imgHeight);
    
    // Draw text
    ctx.fillStyle = '#1a1a1a';
    ctx.font = '24px serif';
    let y = imgHeight + padding + 24;
    for (let i = 0; i < lines.length; i++) {
      ctx.fillText(lines[i], padding, y);
      y += lineHeight;
    }
    
    // Download
    const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `AI_Guide_${item.id}.jpg`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  } catch (err) {
    console.error("Failed to save guide as image", err);
  }
};

export default function App() {
  const [view, setView] = useState<'home' | 'camera'>('home');
  const [history, setHistory] = useState<HistoryItem[]>(() => {
    const saved = localStorage.getItem('guide_history');
    if (saved) {
      try {
        return JSON.parse(saved);
      } catch (e) {
        return [];
      }
    }
    return [];
  });
  const currentGenerationId = useRef<string | null>(null);

  useEffect(() => {
    try {
      const itemsToSave = history.filter(h => !h.isGenerating).slice(0, 10);
      localStorage.setItem('guide_history', JSON.stringify(itemsToSave));
    } catch (e) {
      console.warn("Failed to save history to localStorage", e);
      try {
        const itemsToSave = history.filter(h => !h.isGenerating).slice(0, 3);
        localStorage.setItem('guide_history', JSON.stringify(itemsToSave));
      } catch (e2) {
        console.warn("Still failed to save history", e2);
      }
    }
  }, [history]);

  const handleStartGuide = () => {
    ttsPlayer.init();
    setView('camera');
  };

  const handleBack = () => {
    ttsPlayer.stop();
    currentGenerationId.current = null;
    setView('home');
  };

  const handleCapture = async (base64Image: string) => {
    ttsPlayer.stop();
    const id = Date.now().toString();
    currentGenerationId.current = id;
    ttsPlayer.generationId = id;

    const newItem: HistoryItem = {
      id,
      image: base64Image,
      text: '',
      isGenerating: true,
    };

    setHistory(prev => [newItem, ...prev]);

    let retries = 2;
    while (retries >= 0) {
      try {
        if (currentGenerationId.current !== id) break;

        const base64Data = base64Image.split(',')[1];

        const responseStream = await ai.models.generateContentStream({
          model: 'gemini-3-flash-preview',
          contents: [
            {
              parts: [
                { inlineData: { mimeType: 'image/jpeg', data: base64Data } },
                { text: "你是一个专业的博物馆和艺术展导览员。请对图片中的展品进行专业、详细的解读。你的讲解应该充满热情，知识渊博，让观众最大程度体会看展的乐趣。请直接给出讲解内容，使用中文，不要包含多余的格式。为了让观众尽快听到声音，请让你的第一句话非常简短（例如一句简短的惊叹或欢迎）。" }
              ]
            }
          ]
        });

        let fullText = '';
        let currentSentence = '';

        for await (const chunk of responseStream) {
          if (currentGenerationId.current !== id) {
            break;
          }

          const text = chunk.text;
          fullText += text;
          currentSentence += text;

          setHistory(prev => prev.map(item => 
            item.id === id ? { ...item, text: fullText } : item
          ));

          while (true) {
            const match = currentSentence.match(/([^。！？，；\.,!\?\n]+[。！？，；\.,!\?\n]+)/);
            if (match) {
              const sentence = match[0];
              const textToSpeak = sentence.replace(/[。！？，；\.,!\?\n]+$/, '');
              if (textToSpeak.trim()) {
                ttsPlayer.addText(textToSpeak, id);
              }
              currentSentence = currentSentence.substring(sentence.length);
            } else {
              break;
            }
          }
        }

        if (currentGenerationId.current === id) {
          if (currentSentence.trim().length > 0) {
            const textToSpeak = currentSentence.replace(/[。！？，；\.,!\?\n]+$/, '');
            if (textToSpeak.trim()) {
              ttsPlayer.addText(textToSpeak, id);
            }
          }
          setHistory(prev => prev.map(item => 
            item.id === id ? { ...item, isGenerating: false } : item
          ));
          
          // 在后台自动生成并保存长图
          setTimeout(() => {
            saveGuideAsImage({
              id,
              image: base64Image,
              text: fullText,
              isGenerating: false
            });
          }, 1000);
        }
        break; 
      } catch (error) {
        console.error("Error generating content:", error);
        retries--;
        if (retries < 0) {
          if (currentGenerationId.current === id) {
            setHistory(prev => prev.map(item => 
              item.id === id ? { ...item, text: item.text + "\n\n[导览生成失败，请重试]", isGenerating: false } : item
            ));
          }
        } else {
          await new Promise(resolve => setTimeout(resolve, 1000));
          if (currentGenerationId.current === id) {
            setHistory(prev => prev.map(item => 
              item.id === id ? { ...item, text: '' } : item
            ));
          }
        }
      }
    }
  };

  return (
    <div className="w-full h-screen overflow-hidden bg-black">
      {view === 'home' ? (
        <HomeView onStart={handleStartGuide} history={history} />
      ) : (
        <CameraView 
          onCapture={handleCapture} 
          onBack={handleBack} 
          currentItem={history[0]} 
        />
      )}
    </div>
  );
}

function HomeView({ onStart, history }: { onStart: () => void, history: HistoryItem[] }) {
  const [selectedImage, setSelectedImage] = useState<string | null>(null);

  return (
    <div className="h-full bg-[#f5f5f0] font-serif text-[#1a1a1a] flex flex-col relative">
      <header className="pt-12 pb-6 px-6 bg-white shadow-sm rounded-b-3xl z-10 shrink-0">
        <h1 className="text-3xl font-bold tracking-tight text-center">AI 展览导览</h1>
        <p className="text-center text-gray-500 mt-2 text-sm">随时随地，听懂每一件展品</p>
      </header>

      <div className="flex-1 overflow-y-auto px-4 py-6 space-y-6">
        {history.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-gray-400">
            <ImageIcon size={48} className="mb-4 opacity-50" />
            <p>还没有导览记录</p>
            <p className="text-sm mt-1">点击下方按钮开始你的看展之旅</p>
          </div>
        ) : (
          history.map(item => (
            <div key={item.id} className="bg-white rounded-3xl p-4 shadow-sm flex flex-col gap-4">
              <img 
                src={item.image} 
                alt="Exhibit" 
                className="w-full h-48 object-cover rounded-2xl cursor-pointer active:opacity-80 transition-opacity" 
                onClick={() => setSelectedImage(item.image)}
              />
              <div className="text-sm leading-relaxed text-gray-700 whitespace-pre-wrap">
                {item.text || "正在生成导览..."}
                {item.isGenerating && <span className="animate-pulse">_</span>}
              </div>
            </div>
          ))
        )}
      </div>

      <div className="p-6 bg-gradient-to-t from-[#f5f5f0] to-transparent pb-12 shrink-0">
        <button 
          onClick={onStart}
          className="w-full bg-[#5A5A40] text-white rounded-full py-5 flex items-center justify-center gap-3 shadow-lg active:scale-95 transition-transform"
        >
          <Camera size={28} />
          <span className="text-xl font-medium tracking-wide">进入导览</span>
        </button>
      </div>

      {/* Image Modal */}
      {selectedImage && (
        <div 
          className="fixed inset-0 z-50 bg-black/95 flex items-center justify-center p-4 backdrop-blur-sm"
          onClick={() => setSelectedImage(null)}
        >
          <img 
            src={selectedImage} 
            alt="Full size exhibit" 
            className="max-w-full max-h-full object-contain rounded-lg shadow-2xl"
          />
          <button 
            className="absolute top-6 right-6 text-white p-3 bg-white/10 hover:bg-white/20 rounded-full backdrop-blur-md transition-colors"
            onClick={(e) => {
              e.stopPropagation();
              setSelectedImage(null);
            }}
          >
            <X size={24} />
          </button>
        </div>
      )}
    </div>
  );
}

function CameraView({ 
  onCapture, 
  onBack, 
  currentItem 
}: { 
  onCapture: (image: string) => void, 
  onBack: () => void,
  currentItem?: HistoryItem
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textContainerRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const [zoom, setZoom] = useState(1);
  const [zoomCapabilities, setZoomCapabilities] = useState<{min: number, max: number, step: number} | null>(null);

  useEffect(() => {
    let stream: MediaStream | null = null;
    async function startCamera() {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ 
          video: { facingMode: 'environment' } 
        });
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
        }
        
        const track = stream.getVideoTracks()[0];
        trackRef.current = track;
        
        if (track.getCapabilities) {
          const capabilities = track.getCapabilities() as any;
          if (capabilities.zoom) {
            setZoomCapabilities({
              min: capabilities.zoom.min || 1,
              max: capabilities.zoom.max || 5,
              step: capabilities.zoom.step || 0.1
            });
            const settings = track.getSettings() as any;
            if (settings.zoom) {
              setZoom(settings.zoom);
            }
          }
        }
      } catch (err) {
        console.error("Error accessing camera:", err);
      }
    }
    startCamera();
    return () => {
      if (stream) {
        stream.getTracks().forEach(track => track.stop());
      }
    };
  }, []);

  useEffect(() => {
    if (textContainerRef.current) {
      textContainerRef.current.scrollTop = textContainerRef.current.scrollHeight;
    }
  }, [currentItem?.text]);

  const handleZoomChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const newZoom = parseFloat(e.target.value);
    setZoom(newZoom);
    if (trackRef.current) {
      try {
        await trackRef.current.applyConstraints({
          advanced: [{ zoom: newZoom }]
        });
      } catch (err) {
        console.error("Error applying zoom:", err);
      }
    }
  };

  const handleCapture = () => {
    if (videoRef.current && canvasRef.current) {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      
      // 降低图片分辨率以加快上传和处理速度
      const MAX_SIZE = 800;
      let width = video.videoWidth;
      let height = video.videoHeight;

      if (width > height) {
        if (width > MAX_SIZE) {
          height = Math.round((height * MAX_SIZE) / width);
          width = MAX_SIZE;
        }
      } else {
        if (height > MAX_SIZE) {
          width = Math.round((width * MAX_SIZE) / height);
          height = MAX_SIZE;
        }
      }

      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(video, 0, 0, width, height);
        // 降低图片质量以减小体积
        const base64Image = canvas.toDataURL('image/jpeg', 0.6);
        onCapture(base64Image);
      }
    }
  };

  return (
    <div className="h-full bg-black flex flex-col relative">
      <div className="flex-1 relative overflow-hidden">
        <video 
          ref={videoRef} 
          autoPlay 
          playsInline 
          className="absolute inset-0 w-full h-full object-cover"
        />
        <canvas ref={canvasRef} className="hidden" />
        
        {/* Top Bar */}
        <div className="absolute top-0 left-0 right-0 p-6 flex justify-between items-center bg-gradient-to-b from-black/60 to-transparent z-10">
          <button onClick={onBack} className="p-3 text-white rounded-full bg-black/30 backdrop-blur-md active:scale-95 transition-transform">
            <ArrowLeft size={24} />
          </button>
        </div>

        {/* Current Explanation Overlay */}
        {currentItem && (
          <div 
            ref={textContainerRef}
            className="absolute bottom-6 left-4 right-4 max-h-64 overflow-y-auto bg-black/70 backdrop-blur-md text-white p-5 rounded-3xl text-sm leading-relaxed shadow-2xl border border-white/10 scroll-smooth"
          >
            <div className="flex items-center gap-2 mb-3 opacity-80">
              <div className={`w-2 h-2 rounded-full ${currentItem.isGenerating ? 'bg-green-400 animate-pulse' : 'bg-gray-400'}`}></div>
              <span className="text-xs font-medium uppercase tracking-wider">
                {currentItem.isGenerating ? '正在讲解' : '讲解完成'}
              </span>
            </div>
            <div className="whitespace-pre-wrap font-serif">
              {currentItem.text || "正在观察展品..."}
              {currentItem.isGenerating && <span className="animate-pulse">_</span>}
            </div>
          </div>
        )}
      </div>

      {/* Bottom Bar */}
      <div className="bg-black flex flex-col items-center justify-center pb-8 shrink-0 w-full z-10">
        {zoomCapabilities && (
          <div className="w-full max-w-xs px-6 py-4 flex items-center gap-3">
            <span className="text-white/70 text-xs font-medium">{zoomCapabilities.min}x</span>
            <input
              type="range"
              min={zoomCapabilities.min}
              max={zoomCapabilities.max}
              step={zoomCapabilities.step}
              value={zoom}
              onChange={handleZoomChange}
              className="flex-1 h-1 bg-white/30 rounded-lg appearance-none cursor-pointer outline-none [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:rounded-full"
            />
            <span className="text-white/70 text-xs font-medium">{zoomCapabilities.max}x</span>
          </div>
        )}
        <div className={`flex items-center justify-center ${zoomCapabilities ? 'h-20' : 'h-40'}`}>
          <button 
            onClick={handleCapture}
            className="w-20 h-20 rounded-full border-4 border-white flex items-center justify-center focus:outline-none active:scale-95 transition-transform"
          >
            <div className="w-16 h-16 bg-white rounded-full"></div>
          </button>
        </div>
      </div>
    </div>
  );
}
